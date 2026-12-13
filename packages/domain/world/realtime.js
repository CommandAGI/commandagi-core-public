/**
 * REALTIME SESSIONS (docs/realtime-agents.md): one engine that connects a thread's live media (a microphone, a phone
 * call, a camera, a screen, a unit's state) to a realtime model, and the model's outputs (speech, text, tool calls)
 * back. A harness declares what its model does live (`<harness realtime={…}>`); a session's plan is what one session
 * may do within that; the engine runs a session over ports its host gives it (the api worker for phone calls, this
 * machine's host for local threads and units). Pure: no DOM, network or native device.
 *
 *   realtimeOf(harness)                 the declared capability, checked
 *   sessionPlan(harness, request)       what one session may do: media, audio formats, fps, hz, minutes, cost cap
 *   PROTOCOLS[protocol]                 a provider's wire: our events → its messages, its messages → our events
 *   createRealtimeSession({ … ports })  one session: media in → model; model → media out, tools, records
 *   audio: ulaw/pcm16, resample, convertAudio, dtmfTones, detectDtmf
 *   records: realtimeStream, the record builders, checkRealtimeRecord, foldSession
 *
 * Safety (AGENTS.md § autonomy): the engine records a tool call before it runs and its result after; it never retries
 * a tool, never assumes what a command did, and lets safing tools through every gate.
 */
import { ACTOR_PRINCIPAL } from './grants.js';

// ── what a harness declares ──────────────────────────────────────────────────────────────────────────────────────

export const REALTIME_IN = Object.freeze(['audio', 'video', 'text']);
export const REALTIME_OUT = Object.freeze(['audio', 'text', 'tools']);
/** Audio formats: G.711 μ-law (telephone) and 16-bit little-endian PCM, mono, at a rate. */
export const AUDIO_FORMATS = Object.freeze(['g711-ulaw@8000', 'pcm16@8000', 'pcm16@16000', 'pcm16@24000']);
/** What a session's media can come from. */
export const MEDIA_SOURCES = Object.freeze(['mic', 'phone', 'camera', 'screen', 'unit']);
const AUDIO_SOURCES = new Set(['mic', 'phone']);
const VIDEO_SOURCES = new Set(['camera', 'screen']);
/** The page's video sources a person may turn on and off during a voice session, without a new session. */
const PAGE_VIDEO = Object.freeze(['camera', 'screen']);
/** A unit's medium in a session: its state and its tools (records, the default), or its camera's frames (video). */
export const UNIT_MEDIA = Object.freeze(['records', 'video']);
/** A medium whose frames go to the model: a camera, a screen, or a unit's video channel. */
export const isVideo = m => VIDEO_SOURCES.has(m.source) || (m.source === 'unit' && m.medium === 'video');

export class RealtimeError extends Error {
    constructor(code, message) { super(message); this.name = 'RealtimeError'; this.code = code; }
}
const refuse = (code, message) => { throw new RealtimeError(code, message); };
const positive = x => typeof x === 'number' && Number.isFinite(x) && x > 0;
const listOf = (v, allowed) => Array.isArray(v) && v.length > 0 && v.every(x => allowed.includes(x)) && new Set(v).size === v.length;

/**
 * The realtime capability a harness declares, checked; null when it declares none. Throws on a declaration that does
 * not hold together (the SDK's vocabulary refuses the same in the file).
 */
export function realtimeOf(harness) {
    const r = harness?.realtime;
    if (r === undefined || r === null) return null;
    const where = `harness ${harness.id ?? ''}`.trim();
    if (harness.kind !== 'api' || harness.tasks) refuse('bad_harness', `${where}: realtime is for an api harness that converses (no tasks)`);
    if (!listOf(r.in, REALTIME_IN)) refuse('bad_harness', `${where}: realtime.in is a list of ${REALTIME_IN.join(', ')}`);
    if (!listOf(r.out, REALTIME_OUT)) refuse('bad_harness', `${where}: realtime.out is a list of ${REALTIME_OUT.join(', ')}`);
    const audible = r.in.includes('audio') || r.out.includes('audio');
    if (audible) {
        if (!r.audio || typeof r.audio !== 'object') refuse('bad_harness', `${where}: realtime.audio names the formats it takes and gives ({ in: [...], out: [...] })`);
        if (r.in.includes('audio') && !listOf(r.audio.in, AUDIO_FORMATS)) refuse('bad_harness', `${where}: realtime.audio.in is a list of ${AUDIO_FORMATS.join(', ')}`);
        if (r.out.includes('audio') && !listOf(r.audio.out, AUDIO_FORMATS)) refuse('bad_harness', `${where}: realtime.audio.out is a list of ${AUDIO_FORMATS.join(', ')}`);
    }
    if (r.in.includes('video') && !positive(r.fps)) refuse('bad_harness', `${where}: a harness that takes video says its fps`);
    if (r.out.includes('tools') && !positive(r.hz)) refuse('bad_harness', `${where}: a harness that calls tools says its hz`);
    for (const k of ['minutes', 'videoMinutes']) if (r[k] !== undefined && !positive(r[k])) refuse('bad_harness', `${where}: realtime.${k} is a positive number`);
    return Object.freeze({
        in: Object.freeze([...r.in]), out: Object.freeze([...r.out]),
        audio: audible ? Object.freeze({ in: Object.freeze([...(r.audio.in ?? [])]), out: Object.freeze([...(r.audio.out ?? [])]) }) : null,
        fps: r.fps ?? null, hz: r.hz ?? null, minutes: r.minutes ?? null, videoMinutes: r.videoMinutes ?? null,
    });
}

/**
 * How a host reaches each realtime harness's provider (runtime details keyed by harness id, docs/agents.md § files):
 * the wire protocol, the socket URL for a model, how the key is sent, the service account field it needs, and the
 * voice and the transcriber a session asks for when its agent names none.
 */
export const REALTIME_DETAILS = Object.freeze({
    'openai-realtime': Object.freeze({
        protocol: 'openai-realtime', service: 'openai', need: 'openai.API_KEY', auth: 'bearer', voice: 'marin', transcriber: 'gpt-4o-mini-transcribe',
        url: model => `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`,
    }),
    'google-live': Object.freeze({
        protocol: 'gemini-live', service: 'google', need: 'google.API_KEY', auth: 'query',
        url: () => 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    }),
    'xai-realtime': Object.freeze({
        protocol: 'openai-realtime', service: 'xai', need: 'xai.API_KEY', auth: 'bearer', voice: 'eve', transcriber: 'grok-transcribe',
        url: model => `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(model)}`,
    }),
});

// ── one session's plan ───────────────────────────────────────────────────────────────────────────────────────────

/** The audio format each source carries: a phone call is G.711 μ-law at 8 kHz; the page sends PCM16 at 24 kHz. */
export const SOURCE_AUDIO = Object.freeze({ phone: 'g711-ulaw@8000', mic: 'pcm16@24000' });

/**
 * What one session may do. `request`: `{ media: [{ source, ref?, channel?, medium? }], budget?: { fps, hz, minutes,
 * costMicros }, reply?: 'audio' | 'text' }`. A unit's `medium` is its channel's: `video` (its frames go to the model at
 * the plan's fps, as a camera's do) or `records` (its state and its tools; the default). The plan never raises a bound
 * the harness declares; it refuses a medium the harness cannot take. At most one audio source (a call or a microphone).
 * `shows`: the page's video sources the person may turn on and off in a microphone session of a harness that sees (the
 * page's `{ video, source, on }`), so adding the camera or the screen needs no new session; the plan's fps is set for
 * them, and `videoMinutes` is the cap that holds once one is on.
 */
export function sessionPlan(harness, request = {}) {
    const caps = realtimeOf(harness);
    if (!caps) refuse('not_realtime', `${harness?.id ?? 'this harness'} is not a realtime harness`);
    const media = (request.media ?? []).map(m => {
        if (!m || !MEDIA_SOURCES.includes(m.source)) refuse('bad_request', `a medium's source is one of ${MEDIA_SOURCES.join(', ')}`);
        if (m.medium !== undefined && (m.source !== 'unit' || !UNIT_MEDIA.includes(m.medium))) refuse('bad_request', `a unit's medium is its channel's: ${UNIT_MEDIA.join(' or ')}`);
        return Object.freeze({ source: m.source, ...(m.ref ? { ref: String(m.ref) } : {}), ...(m.channel ? { channel: String(m.channel) } : {}), ...(m.medium === 'video' ? { medium: 'video' } : {}) });
    });
    // A typed conversation with a realtime agent is a session with no medium, replying in text.
    if (!media.length && request.reply !== 'text') refuse('bad_request', 'a session has at least one medium, or replies in text');
    const audible = media.filter(m => AUDIO_SOURCES.has(m.source));
    if (audible.length > 1) refuse('bad_request', 'a session has at most one audio source (a call or a microphone)');
    if (audible.length && !caps.in.includes('audio')) refuse('model_cannot', `${harness.id} does not take audio`);
    if (media.some(isVideo) && !caps.in.includes('video')) refuse('model_cannot', `${harness.id} does not take video`);
    if (media.some(m => m.source === 'unit' && !isVideo(m)) && !(caps.in.includes('text') && caps.out.includes('tools'))) refuse('model_cannot', `${harness.id} cannot read a unit's state and act on it (text in, tools out)`);
    const reply = request.reply ?? (audible.length && caps.out.includes('audio') ? 'audio' : 'text');
    if (!['audio', 'text'].includes(reply) || !caps.out.includes(reply)) refuse('model_cannot', `${harness.id} does not reply with ${reply}`);
    const b = request.budget ?? {};
    for (const k of ['fps', 'hz', 'minutes', 'costMicros']) if (b[k] !== undefined && !positive(b[k])) refuse('bad_request', `budget.${k} is a positive number`);
    const lower = (asked, declared) => (declared === null ? asked ?? null : Math.min(asked ?? declared, declared));
    let audio = null;
    if (audible.length) {
        const media = SOURCE_AUDIO[audible[0].source];
        const modelIn = caps.audio.in.includes(media) ? media : caps.audio.in[0];
        const modelOut = reply === 'audio' ? (caps.audio.out.includes(media) ? media : caps.audio.out[0]) : null;
        audio = Object.freeze({ media, modelIn, modelOut });
    }
    const video = media.some(isVideo);
    const shows = caps.in.includes('video') && media.some(m => m.source === 'mic') ? PAGE_VIDEO : [];
    const minutes = lower(b.minutes, video && caps.videoMinutes ? caps.videoMinutes : caps.minutes) ?? 60;
    return Object.freeze({
        harness: harness.id, in: caps.in, out: caps.out, media: Object.freeze(media), reply, audio,
        fps: video || shows.length ? lower(b.fps, caps.fps) : null,
        hz: caps.out.includes('tools') ? lower(b.hz, caps.hz) : null,
        minutes, costMicros: b.costMicros ?? null,
        shows: Object.freeze(shows),
        videoMinutes: shows.length && caps.videoMinutes ? Math.min(minutes, caps.videoMinutes) : null,
    });
}

// ── audio ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One G.711 μ-law byte to a 16-bit linear sample. */
export function ulawToLinear(u) {
    u = ~u & 0xff;
    let t = ((u & 0x0f) << 3) + 0x84;
    t <<= (u & 0x70) >> 4;
    return u & 0x80 ? 0x84 - t : t - 0x84;
}
/** One 16-bit linear sample to a G.711 μ-law byte. */
export function linearToUlaw(s) {
    const sign = s < 0 ? 0x80 : 0;
    let m = Math.min(Math.abs(s), 32635) + 0x84;
    let exp = 7;
    for (let mask = 0x4000; (m & mask) === 0 && exp > 0; exp--, mask >>= 1);
    const mant = (m >> (exp + 3)) & 0x0f;
    return ~(sign | (exp << 4) | mant) & 0xff;
}
const parseFormat = f => {
    if (!AUDIO_FORMATS.includes(f)) refuse('bad_audio', `audio format ${f} is not one of ${AUDIO_FORMATS.join(', ')}`);
    const [codec, rate] = f.split('@');
    return { codec, rate: Number(rate) };
};
/** Bytes of a format to PCM16 samples. */
export function decodeAudio(bytes, format) {
    const { codec } = parseFormat(format);
    if (codec === 'g711-ulaw') return Int16Array.from(bytes, ulawToLinear);
    const out = new Int16Array(bytes.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = (bytes[2 * i] | (bytes[2 * i + 1] << 8)) << 16 >> 16;
    return out;
}
/** PCM16 samples to bytes of a format. */
export function encodeAudio(pcm, format) {
    const { codec } = parseFormat(format);
    if (codec === 'g711-ulaw') return Uint8Array.from(pcm, linearToUlaw);
    const out = new Uint8Array(pcm.length * 2);
    for (let i = 0; i < pcm.length; i++) { out[2 * i] = pcm[i] & 0xff; out[2 * i + 1] = (pcm[i] >> 8) & 0xff; }
    return out;
}
/**
 * PCM16 from one rate to another. Down by a whole factor averages each group (a box low-pass, enough for speech);
 * otherwise linear interpolation.
 */
export function resample(pcm, from, to) {
    if (from === to) return pcm;
    if (from > to && from % to === 0) {
        const k = from / to, out = new Int16Array(Math.floor(pcm.length / k));
        for (let i = 0; i < out.length; i++) { let s = 0; for (let j = 0; j < k; j++) s += pcm[i * k + j]; out[i] = Math.round(s / k); }
        return out;
    }
    const n = Math.floor((pcm.length * to) / from), out = new Int16Array(n);
    for (let i = 0; i < n; i++) {
        const x = (i * from) / to, i0 = Math.floor(x), f = x - i0;
        const a = pcm[i0] ?? 0, b = pcm[i0 + 1] ?? a;
        out[i] = Math.round(a + (b - a) * f);
    }
    return out;
}
/** Bytes of one format to bytes of another. */
export function convertAudio(bytes, from, to) {
    if (from === to) return bytes;
    return encodeAudio(resample(decodeAudio(bytes, from), parseFormat(from).rate, parseFormat(to).rate), to);
}
/** Seconds of audio in so many bytes of a format. */
export function audioSeconds(byteLength, format) {
    const { codec, rate } = parseFormat(format);
    return byteLength / (codec === 'g711-ulaw' ? rate : 2 * rate);
}

const DTMF_ROWS = [697, 770, 852, 941];
const DTMF_COLS = [1209, 1336, 1477, 1633];
const DTMF_KEYS = ['123A', '456B', '789C', '*0#D'];
export const DTMF_DIGITS = /^[0-9A-D*#w]+$/;
/**
 * Keypresses as audio (in-band DTMF, ITU-T Q.23): each digit a pair of tones for `toneMs`, then `gapMs` of silence.
 * `w` waits half a second. PCM16 at `rate`.
 */
export function dtmfTones(digits, rate = 8000, { toneMs = 120, gapMs = 80, level = 0.35 } = {}) {
    if (!DTMF_DIGITS.test(digits)) refuse('bad_request', `digits are 0-9, A-D, * and # (w waits half a second), not ${JSON.stringify(digits)}`);
    const parts = [];
    for (const d of digits) {
        if (d === 'w') { parts.push(new Int16Array(Math.round(rate / 2))); continue; }
        const r = DTMF_KEYS.findIndex(row => row.includes(d)), c = DTMF_KEYS[r].indexOf(d);
        const n = Math.round((rate * toneMs) / 1000), tone = new Int16Array(n);
        for (let i = 0; i < n; i++) tone[i] = Math.round(32767 * level * (Math.sin((2 * Math.PI * DTMF_ROWS[r] * i) / rate) + Math.sin((2 * Math.PI * DTMF_COLS[c] * i) / rate)));
        parts.push(tone, new Int16Array(Math.round((rate * gapMs) / 1000)));
    }
    const out = new Int16Array(parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}
function goertzel(block, freq, rate) {
    const w = (2 * Math.PI * freq) / rate, coeff = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < block.length; i++) { const s = block[i] + coeff * s1 - s2; s2 = s1; s1 = s; }
    return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}
/**
 * The keypresses in PCM16 audio (a Goertzel detector over ~25 ms blocks). A digit counts when it holds for two blocks
 * in a row; it counts again only after a block without it. For audio where a provider gives no keypress events.
 */
export function createDtmfDetector(rate = 8000) {
    const size = Math.round(rate * 0.0256);
    let rest = new Int16Array(0), last = null, held = 0, reported = false;
    return function feed(pcm) {
        const buf = new Int16Array(rest.length + pcm.length);
        buf.set(rest); buf.set(pcm, rest.length);
        let digits = '', at = 0;
        for (; at + size <= buf.length; at += size) {
            const block = buf.subarray(at, at + size);
            let energy = 0;
            for (let i = 0; i < block.length; i++) energy += block[i] * block[i];
            const rows = DTMF_ROWS.map(f => goertzel(block, f, rate)), cols = DTMF_COLS.map(f => goertzel(block, f, rate));
            const r = rows.indexOf(Math.max(...rows)), c = cols.indexOf(Math.max(...cols));
            // Both tones carry most of the block's energy, and neither is far weaker than the other (twist).
            const tonal = energy > size * 1e5 && (rows[r] + cols[c]) * 2 / size > 0.6 * energy && rows[r] < 8 * cols[c] && cols[c] < 8 * rows[r];
            const key = tonal ? DTMF_KEYS[r][c] : null;
            if (key && key === last) { held++; if (held >= 2 && !reported) { digits += key; reported = true; } }
            else { last = key; held = key ? 1 : 0; reported = false; }
        }
        rest = buf.slice(at);
        return digits;
    };
}
/** The keypresses in one stretch of audio. */
export const detectDtmf = (pcm, rate = 8000) => createDtmfDetector(rate)(pcm);

/** Base64 of bytes, and back (no Buffer: the worker has none). */
export function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
export function fromBase64(b64) {
    const s = atob(b64), out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}

// ── the providers' wires ─────────────────────────────────────────────────────────────────────────────────────────
//
// Our events from a provider: ready, audio { format, b64 }, heard { text }, said { text }, tool { call, name, args },
// interrupted, turn-end, usage { tokens }, error { message, fatal }, end { reason }.

const OPENAI_FORMAT = { 'g711-ulaw@8000': { type: 'audio/pcmu' }, 'pcm16@24000': { type: 'audio/pcm', rate: 24000 } };
const parseArgs = s => { try { return typeof s === 'string' ? JSON.parse(s || '{}') : s ?? {}; } catch { return null; } };

/** OpenAI's Realtime API (GA, `wss://api.openai.com/v1/realtime`); xAI's voice agent API speaks the same wire. */
const openaiRealtime = Object.freeze({
    setup(plan, { model, instructions, tools, voice, transcriber }) {
        const audio = {};
        if (plan.audio) {
            audio.input = { format: OPENAI_FORMAT[plan.audio.modelIn], turn_detection: { type: 'server_vad' }, ...(transcriber ? { transcription: { model: transcriber } } : {}) };
            if (plan.audio.modelOut) audio.output = { format: OPENAI_FORMAT[plan.audio.modelOut], ...(voice ? { voice } : {}) };
        }
        return [{
            type: 'session.update',
            session: {
                type: 'realtime', model, instructions,
                output_modalities: [plan.reply],
                ...(plan.audio ? { audio } : {}),
                tools: tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })),
                tool_choice: 'auto',
            },
        }];
    },
    audio: b64 => [{ type: 'input_audio_buffer.append', audio: b64 }],
    frame: (b64, mime = 'image/jpeg', id) => [{ type: 'conversation.item.create', item: { ...(id ? { id } : {}), type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:${mime};base64,${b64}` }] } }],
    // A frame is an item of the conversation, and each answer reads the conversation again: an old one is deleted.
    forget: id => [{ type: 'conversation.item.delete', item_id: id }],
    text: text => [{ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }],
    respond: () => [{ type: 'response.create' }],
    // `after`: what the tool's answer adds before the model answers again (its picture).
    toolResult: (call, _name, output, after = []) => [
        { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call, output: JSON.stringify(output) } },
        ...after,
        { type: 'response.create' },
    ],
    decoder(plan) {
        const fmt = plan.audio?.modelOut;
        // What the person said is one `heard` per input item, once the item is committed. OpenAI completes an item's
        // transcript once, after its commit; xAI completes it again and again as it grows (2026-10-16), the last after
        // the commit. A transcript that names no item is heard at once.
        const latest = new Map(), committed = new Set(), told = new Set();
        const hear = id => {
            const text = latest.get(id);
            if (!text || told.has(id) || !committed.has(id)) return [];
            told.add(id);
            return [{ type: 'heard', text }];
        };
        return msg => {
            switch (msg?.type) {
                case 'input_audio_buffer.committed': if (msg.item_id) { committed.add(msg.item_id); return hear(msg.item_id); } return [];
                case 'session.created': return [];
                case 'session.updated': return [{ type: 'ready' }];
                // GA names the audio `output_audio`; the beta wire (which xAI follows) names it `audio`.
                case 'response.output_audio.delta': case 'response.audio.delta': return fmt ? [{ type: 'audio', format: fmt, b64: msg.delta }] : [];
                case 'response.output_audio_transcript.done': case 'response.audio_transcript.done': return msg.transcript ? [{ type: 'said', text: msg.transcript }] : [];
                case 'response.output_text.done': case 'response.text.done': return msg.text ? [{ type: 'said', text: msg.text }] : [];
                case 'conversation.item.input_audio_transcription.completed': {
                    const text = msg.transcript?.trim();
                    if (!text) return [];
                    if (!msg.item_id) return [{ type: 'heard', text }];
                    latest.set(msg.item_id, text);
                    return hear(msg.item_id);
                }
                case 'input_audio_buffer.speech_started': return [{ type: 'interrupted' }];
                case 'response.function_call_arguments.done': return [{ type: 'tool', call: msg.call_id, name: msg.name, args: parseArgs(msg.arguments) }];
                case 'response.done': {
                    const u = msg.response?.usage, out = [{ type: 'turn-end' }];
                    if (u) out.unshift({
                        type: 'usage', tokens: {
                            audioIn: u.input_token_details?.audio_tokens ?? 0, textIn: u.input_token_details?.text_tokens ?? 0,
                            imageIn: u.input_token_details?.image_tokens ?? 0, cachedIn: u.input_token_details?.cached_tokens ?? 0,
                            cachedAudioIn: u.input_token_details?.cached_tokens_details?.audio_tokens ?? 0,
                            audioOut: u.output_token_details?.audio_tokens ?? 0, textOut: u.output_token_details?.text_tokens ?? 0,
                        },
                    });
                    if (msg.response?.status === 'failed') out.push({ type: 'error', message: msg.response?.status_details?.error?.message ?? 'the response failed', fatal: false });
                    return out;
                }
                case 'error': return [{ type: 'error', message: msg.error?.message ?? 'error', fatal: false }];
                default: return [];
            }
        };
    },
});

const GEMINI_MIME = { 'pcm16@16000': 'audio/pcm;rate=16000', 'pcm16@24000': 'audio/pcm;rate=24000' };
/** Google's Gemini Live API (`BidiGenerateContent` over a WebSocket). */
const geminiLive = Object.freeze({
    setup(plan, { model, instructions, tools, voice }) {
        return [{
            setup: {
                model: model.startsWith('models/') ? model : `models/${model}`,
                generationConfig: { responseModalities: [plan.reply.toUpperCase()], ...(voice && plan.reply === 'audio' ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } : {}) },
                systemInstruction: { parts: [{ text: instructions }] },
                ...(tools.length ? { tools: [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters })) }] } : {}),
                ...(plan.audio ? { inputAudioTranscription: {} } : {}),
                ...(plan.audio?.modelOut ? { outputAudioTranscription: {} } : {}),
            },
        }];
    },
    audio: (b64, plan) => [{ realtimeInput: { audio: { data: b64, mimeType: GEMINI_MIME[plan.audio.modelIn] } } }],
    frame: (b64, mime = 'image/jpeg') => [{ realtimeInput: { video: { data: b64, mimeType: mime } } }],
    text: text => [{ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: false } }],
    respond: () => [{ clientContent: { turnComplete: true } }],
    toolResult: (call, name, output, after = []) => [{ toolResponse: { functionResponses: [{ id: call, name, response: { output } } ] } }, ...after],
    decoder(plan) {
        // Gemini sends transcripts in pieces; an utterance is whole at the turn's end, or when the other side speaks.
        let heard = '', said = '';
        const flushHeard = out => { if (heard.trim()) out.push({ type: 'heard', text: heard.trim() }); heard = ''; };
        const flushSaid = out => { if (said.trim()) out.push({ type: 'said', text: said.trim() }); said = ''; };
        return msg => {
            const out = [];
            if (msg?.setupComplete) out.push({ type: 'ready' });
            const sc = msg?.serverContent;
            if (sc) {
                if (sc.inputTranscription?.text) heard += sc.inputTranscription.text;
                if (sc.outputTranscription?.text) { flushHeard(out); said += sc.outputTranscription.text; }
                for (const p of sc.modelTurn?.parts ?? []) {
                    if (p.inlineData?.mimeType?.startsWith('audio/pcm')) { flushHeard(out); out.push({ type: 'audio', format: plan.audio?.modelOut ?? 'pcm16@24000', b64: p.inlineData.data }); }
                    else if (typeof p.text === 'string' && plan.reply === 'text') said += p.text;
                }
                if (sc.interrupted) { flushSaid(out); out.push({ type: 'interrupted' }); }
                if (sc.turnComplete) { flushHeard(out); flushSaid(out); out.push({ type: 'turn-end' }); }
            }
            for (const f of msg?.toolCall?.functionCalls ?? []) out.push({ type: 'tool', call: f.id, name: f.name, args: f.args ?? {} });
            const u = msg?.usageMetadata;
            if (u) {
                const by = (list, m) => (list ?? []).filter(d => d.modality === m).reduce((s, d) => s + (d.tokenCount ?? 0), 0);
                out.push({ type: 'usage', tokens: {
                    audioIn: by(u.promptTokensDetails, 'AUDIO'), textIn: by(u.promptTokensDetails, 'TEXT'), imageIn: by(u.promptTokensDetails, 'IMAGE') + by(u.promptTokensDetails, 'VIDEO'),
                    cachedIn: u.cachedContentTokenCount ?? 0, audioOut: by(u.responseTokensDetails, 'AUDIO'), textOut: by(u.responseTokensDetails, 'TEXT'),
                } });
            }
            if (msg?.goAway) out.push({ type: 'end', reason: `the provider ends the session in ${msg.goAway.timeLeft ?? 'a moment'}` });
            if (msg?.error) out.push({ type: 'error', message: msg.error.message ?? 'error', fatal: true });
            return out;
        };
    },
});

export const PROTOCOLS = Object.freeze({ 'openai-realtime': openaiRealtime, 'gemini-live': geminiLive });

// ── the session's records ────────────────────────────────────────────────────────────────────────────────────────

const AGENT_SLUG = /[^a-z0-9-]+/g;
/** The run's own stream of one agent's realtime sessions (no unit; format `realtime`). */
export const realtimeStream = agent => {
    const slug = String(agent ?? '').toLowerCase().replace(AGENT_SLUG, '-').replace(/^-+|-+$/g, '').slice(0, 80);
    if (!slug) throw Error(`invalid agent ${agent}`);
    return Object.freeze({ id: `realtime-${slug}`, dir: 'duplex', medium: 'records', format: 'realtime' });
};
/**
 * The sound of a host session, recorded (the owner, 2026-10-15: "yes, always"): two audio streams of the run beside the
 * session's records, one a direction. `heard` is the person's microphone as the model got it, `said` the model's voice
 * as the page played it. Each stream's one file is `audio.wav`: WAV clips appended whole (docs/formats.md § audio
 * clips), their places in the `-at` stream beside it.
 */
export const soundStreams = agent => {
    const { id } = realtimeStream(agent);
    return Object.freeze({
        heard: Object.freeze({ id: `${id}-heard`, dir: 'in', medium: 'audio', format: 'audio' }),
        said: Object.freeze({ id: `${id}-said`, dir: 'out', medium: 'audio', format: 'audio' }),
    });
};
/** The file format of both sound streams. */
export const SOUND_FORMAT = 'wav';
/** One WAV clip (RIFF, 16-bit mono PCM) of `pcm` (little-endian samples) at `rate` Hz. */
export function wavClip(pcm, rate) {
    const data = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm), out = new Uint8Array(44 + data.length), v = new DataView(out.buffer);
    const text = (at, s) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
    text(0, 'RIFF'); v.setUint32(4, 36 + data.length, true); text(8, 'WAVE'); text(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    text(36, 'data'); v.setUint32(40, data.length, true);
    out.set(data, 44);
    return out;
}
export const REALTIME_EVENTS = Object.freeze(['session', 'heard', 'said', 'tool-result', 'dtmf', 'usage', 'end', 'note', 'mute']);
export const END_STATES = Object.freeze(['ended', 'failed', 'unknown']);
const SESSION = /^rt-[a-z0-9]{6,40}$/;
const clip = (v, n) => { const s = typeof v === 'string' ? v : JSON.stringify(v ?? null); return s.length > n ? `${s.slice(0, n)}…` : s; };
const defined = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

/** A record of a session's stream, checked: written by its host (src operator), naming its session. */
export function checkRealtimeRecord(r) {
    if (!r || r.src !== 'operator') throw Error('a realtime record is written by its host (src operator)');
    if (!SESSION.test(r.session ?? '')) throw Error(`invalid session id ${r.session}`);
    if (r.kind === 'command') {
        if (r.verb !== 'tool') throw Error('the command of a realtime stream is a tool call');
        if (!ACTOR_PRINCIPAL.test(r.by ?? '')) throw Error('a tool call names the principal that made it (by)');
        if (!r.call || !r.name) throw Error('a tool call names its call id and tool');
        return r;
    }
    if (r.kind !== 'event' || !REALTIME_EVENTS.includes(r.event)) throw Error(`a realtime record is a tool command or one of the events ${REALTIME_EVENTS.join(', ')}`);
    if (r.event === 'end' && !END_STATES.includes(r.status)) throw Error(`a session ends ${END_STATES.join(', ')}`);
    if (r.event === 'dtmf' && (!DTMF_DIGITS.test(r.digits ?? '') || !['in', 'out'].includes(r.direction))) throw Error('a keypress record has digits and a direction');
    return r;
}
const ev = (session, event, rest) => checkRealtimeRecord(defined({ src: 'operator', kind: 'event', event, session, ...rest }));
export const records = Object.freeze({
    open: ({ session, harness, model, agent, plan, audio }) => ev(session, 'session', { harness, model, agent, media: plan.media, plan: { reply: plan.reply, audio: plan.audio, fps: plan.fps, hz: plan.hz, minutes: plan.minutes, costMicros: plan.costMicros, ...(plan.shows?.length ? { shows: plan.shows } : {}) }, audio }),
    heard: (session, text, from) => ev(session, 'heard', { text: clip(text, 4000), from }),
    said: (session, text) => ev(session, 'said', { text: clip(text, 4000) }),
    tool: (session, { call, name, args, by }) => checkRealtimeRecord(defined({ src: 'operator', kind: 'command', verb: 'tool', session, call: String(call).slice(0, 120), name: String(name).slice(0, 120), args: args === undefined ? undefined : clip(args, 4000), by })),
    toolResult: (session, { call, ok, output }) => ev(session, 'tool-result', { call: String(call).slice(0, 120), ok: !!ok, output: output === undefined ? undefined : clip(output, 2000) }),
    dtmf: (session, digits, direction) => ev(session, 'dtmf', { digits, direction }),
    mute: (session, on) => ev(session, 'mute', { on: !!on }),
    usage: (session, m) => ev(session, 'usage', { seconds: m.seconds, audioInS: round(m.audioInS), audioOutS: round(m.audioOutS), frames: m.frames, states: m.states, texts: m.texts, tools: m.tools, tokens: m.tokens, costMicros: m.costMicros }),
    note: (session, text) => ev(session, 'note', { text: clip(text, 2000) }),
    end: (session, status, reason) => ev(session, 'end', { status, reason: reason ? clip(reason, 1000) : undefined }),
});
const round = x => Math.round(x * 100) / 100;

/** One session's records folded: { session, harness, model, agent, opened, ended, status, heard, said, tools, dtmf, usage, summary }. A session with no end is `interrupted`. */
export function foldSession(recs, session) {
    const own = (recs ?? []).filter(r => r.session === session);
    const open = own.find(r => r.event === 'session'), end = own.find(r => r.event === 'end');
    const usage = own.filter(r => r.event === 'usage').at(-1) ?? null;
    return defined({
        session, harness: open?.harness, model: open?.model, agent: open?.agent, opened: open?.t, ended: end?.t,
        status: end ? end.status : 'interrupted', reason: end?.reason,
        heard: own.filter(r => r.event === 'heard').length, said: own.filter(r => r.event === 'said').length,
        tools: own.filter(r => r.kind === 'command').length,
        dtmf: own.filter(r => r.event === 'dtmf').map(r => `${r.direction}:${r.digits}`),
        usage,
    });
}

// ── the meter ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Prices from the catalog (realtime-prices.js `realtimeRates`): micro-USD per million tokens (`audioIn`, `audioOut`,
 * `textIn`, `textOut`, `imageIn`, `cachedIn`), and for a provider that prices a session by its time, per started minute
 * (`sessionMinute`) and per text input (`textMessage`). A part of the cost not measured is null, never 0: the tokens'
 * part until a provider reported tokens. The time's part is known from the session's start.
 */
export function createMeter(prices = null) {
    const m = { audioInS: 0, audioOutS: 0, frames: 0, states: 0, texts: 0, tools: 0, seconds: 0, tokens: null, costMicros: null };
    const byTime = !!(prices?.sessionMinute || prices?.textMessage);
    let tokenCost = null;
    const cost = () => {
        if (!prices) return;
        const timed = byTime ? Math.ceil(m.seconds / 60) * (prices.sessionMinute ?? 0) + m.texts * (prices.textMessage ?? 0) : null;
        m.costMicros = tokenCost === null && timed === null ? null : Math.round((tokenCost ?? 0) + (timed ?? 0));
    };
    cost();
    return Object.freeze({
        get value() { return { ...m, tokens: m.tokens && { ...m.tokens } }; },
        audioIn: s => { m.audioInS += s; },
        audioOut: s => { m.audioOutS += s; },
        frame: () => { m.frames++; },
        state: () => { m.states++; },
        tool: () => { m.tools++; },
        /** One text input to the model: a typed line, a unit's state, a keypress said in words. */
        text: () => { m.texts++; cost(); },
        /** The session's age in seconds, by its host's clock: what a price per minute charges. */
        elapsed(s) { m.seconds = Math.max(m.seconds, Math.ceil(s)); cost(); },
        tokens(t) {
            m.tokens ??= { audioIn: 0, audioOut: 0, textIn: 0, textOut: 0, imageIn: 0, cachedIn: 0, cachedAudioIn: 0 };
            for (const k of Object.keys(m.tokens)) m.tokens[k] += t[k] ?? 0;
            if (!prices) return;
            // Cached tokens are part of the input counts (OpenAI reports them inside them): they are billed once, at the cached price.
            const k = m.tokens, cachedText = Math.max(0, k.cachedIn - k.cachedAudioIn);
            const billed = { audioIn: Math.max(0, k.audioIn - k.cachedAudioIn), textIn: Math.max(0, k.textIn - cachedText), imageIn: k.imageIn, audioOut: k.audioOut, textOut: k.textOut, cachedIn: k.cachedIn };
            tokenCost = Object.entries(billed).reduce((s, [b, n]) => s + (n * (prices[b] ?? 0)) / 1e6, 0);
            cost();
        },
    });
}

// ── one session ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The frames a session keeps in the provider's conversation (a wire that can forget one): each answer reads the
 * conversation again, so every frame kept is paid again on every answer (OpenAI: about 320 tokens a frame).
 */
export const FRAMES_KEPT = 3;
const VIDEO_WORDS = { camera: 'their camera', screen: 'their screen' };

/** The tools every session has: end it with a summary; on a call, press keys. */
export const SESSION_TOOLS = Object.freeze({
    end: Object.freeze({ name: 'end_session', description: 'End this live session (on a phone call: hang up). Say goodbye first. Give a short summary of what was done and agreed.', parameters: { type: 'object', properties: { summary: { type: 'string', description: 'What was done and agreed, in two or three sentences.' } }, required: ['summary'] } }),
    dtmf: Object.freeze({ name: 'send_dtmf', description: 'Press keys on the phone call (an automated menu: "press 1 for …"). Digits 0-9, * and #; w waits half a second.', parameters: { type: 'object', properties: { digits: { type: 'string' } }, required: ['digits'] } }),
});

/**
 * One realtime session. The host wires `ports`:
 *   model:  { send(message) }                     the provider's socket (the host parses what comes back and calls fromModel)
 *   media:  { send(event) }                       out to the call or page: { type: audio, format, b64 } | { type: clear } | { type: dtmf, digits } | { type: end, reason }
 *   record(record)                                append a record (without t, seq, hlc) to the session's stream
 *   say({ from, text })                           a line of the thread's conversation
 *   sound({ direction, rate, pcm })               optional: the 16-bit PCM the person said (`heard`) and the model said (`said`)
 *   now()                                         milliseconds
 * `tools`: [{ name, description, parameters, run(args, { session, by }) → { ok, output }, act?: true, safing?: true }]:
 * an `act` tool is held to the plan's hz; a `safing` tool never is.
 * Returns { start(), fromModel(message), input(event), tick(), close(status, reason), plan, meter, closed, showing }.
 */
export function createRealtimeSession({ session, plan, protocol, model, agent, by, instructions, voice, transcriber, tools = [], prices = null, heardAs = 'person:unknown', ports }) {
    if (!SESSION.test(session ?? '')) throw Error(`invalid session id ${session}`);
    const wire = PROTOCOLS[protocol];
    if (!wire) throw Error(`no realtime protocol ${protocol}`);
    if (!ACTOR_PRINCIPAL.test(by ?? '')) throw Error('a session acts as a principal (by: agent:<id>)');
    const onCall = plan.media.some(m => m.source === 'phone');
    const all = [SESSION_TOOLS.end, ...(onCall ? [SESSION_TOOLS.dtmf] : []), ...tools];
    const byName = new Map(all.map(t => [t.name, t]));
    const decode = wire.decoder(plan);
    const meter = createMeter(prices);
    const started = ports.now();
    let closed = false, ending = null, lastFrame = -Infinity, lastAct = -Infinity, lastState = new Map(), lastUsage = started, ready = false;
    const pending = [];
    // The video sources showing now (a unit's camera by its ref); a page source of `plan.shows` turns on and off.
    const showing = new Set(plan.media.filter(isVideo).map(m => (m.source === 'unit' ? m.ref : m.source)));
    let shown = showing.size > 0, frameCount = 0, muted = false;
    const framesKept = [];
    const send = msgs => { for (const m of msgs) ports.model.send(m); };
    // Each text input the model is given is counted: a provider may price it.
    const text = line => { meter.text(); return wire.text(line); };
    const sendWhenReady = msgs => (ready ? send(msgs) : pending.push(...msgs));
    const record = r => ports.record(r);
    // The sound, as 16-bit PCM, goes to the host that records it; a telephone's μ-law is not recorded here.
    const sound = (direction, format, bytes) => { const rate = /^pcm16@(\d+)$/.exec(format)?.[1]; if (rate && ports.sound) ports.sound({ direction, rate: Number(rate), pcm: bytes }); };

    /** One picture as the wire's frame item, counted; on a wire that can forget, the oldest past FRAMES_KEPT leaves. */
    function framed(b64, mime) {
        meter.frame();
        if (!wire.forget) return wire.frame(b64, mime);
        const id = `${session}-f${++frameCount}`;
        framesKept.push(id);
        return [...wire.frame(b64, mime, id), ...(framesKept.length > FRAMES_KEPT ? wire.forget(framesKept.shift()) : [])];
    }

    async function runTool({ call, name, args }) {
        record(records.tool(session, { call, name, args: args ?? undefined, by }));
        meter.tool();
        const done = (ok, output) => { record(records.toolResult(session, { call, ok, output })); return output; };
        const t = byName.get(name);
        let output, picture = [];
        if (!t) output = done(false, `there is no tool ${name}`);
        else if (args === null) output = done(false, 'the arguments were not JSON');
        else if (name === SESSION_TOOLS.end.name) {
            done(true, 'ending');
            if (args.summary) ports.say({ from: by, text: String(args.summary) });
            // The turn that called it may still carry speech and its usage: close at its end (or 5 s later, in tick).
            ending = { at: ports.now(), reason: args.summary ? `summary: ${args.summary}` : 'the agent ended it' };
            return undefined;
        } else if (name === SESSION_TOOLS.dtmf.name) {
            const digits = String(args.digits ?? '');
            if (!DTMF_DIGITS.test(digits)) output = done(false, 'digits are 0-9, A-D, * and #');
            else { record(records.dtmf(session, digits, 'out')); ports.media.send({ type: 'dtmf', digits }); output = done(true, `pressed ${digits}`); }
        } else if (t.act && !t.safing && plan.hz && ports.now() - lastAct < 1000 / plan.hz) {
            // Not sent: a refusal is the tool's answer, and the model decides again. Nothing is retried for it.
            output = done(false, `refused: at most ${plan.hz} actions a second; nothing was sent`);
        } else {
            if (t.act) lastAct = ports.now();
            try {
                const r = await t.run(args, { session, by });
                output = done(!!r?.ok, r?.output ?? null);
                // A tool that answers with a picture (a computer's screenshot): the model sees it, as a frame it asked for.
                if (r?.image?.b64) picture = framed(r.image.b64, r.image.mime);
            } catch (e) {
                // A tool that threw did not say what happened: unknown, never "not done".
                output = done(false, `unknown: ${e?.message ?? e}`);
            }
        }
        if (!closed) send(wire.toolResult(call, name, output, picture));
        return undefined;
    }

    function close(status, reason) {
        if (closed) return;
        closed = true;
        meter.elapsed((ports.now() - started) / 1000);
        record(records.usage(session, meter.value));
        record(records.end(session, status, reason));
        ports.media.send({ type: 'end', reason });
    }

    return {
        session, plan, meter,
        get closed() { return closed; },
        /** The video sources showing now. */
        get showing() { return [...showing]; },
        /** Whether the microphone is muted: no audio reaches the model while it is. */
        get muted() { return muted; },
        start() {
            record(records.open({ session, harness: plan.harness, model, agent, plan, audio: ports.sound ? 'recorded' : 'not recorded' }));
            send(wire.setup(plan, { model, instructions, tools: all, voice, transcriber }));
        },
        /** A message from the provider (parsed JSON). */
        async fromModel(msg) {
            if (closed) return;
            for (const e of decode(msg)) {
                switch (e.type) {
                    case 'ready': ready = true; send(pending.splice(0)); break;
                    case 'audio': {
                        const out = plan.audio.media;
                        const bytes = e.format === out ? null : convertAudio(fromBase64(e.b64), e.format, out);
                        const b64 = bytes ? toBase64(bytes) : e.b64;
                        sound('said', out, bytes ?? fromBase64(e.b64));
                        meter.audioOut(audioSeconds(bytes ? bytes.length : (e.b64.length * 3) / 4, out));
                        ports.media.send({ type: 'audio', format: out, b64 });
                        break;
                    }
                    case 'heard': record(records.heard(session, e.text, heardAs)); ports.say({ from: heardAs, text: e.text }); break;
                    case 'said': record(records.said(session, e.text)); ports.say({ from: by, text: e.text }); break;
                    case 'interrupted': ports.media.send({ type: 'clear' }); break;
                    case 'tool': await runTool(e); break;
                    case 'usage': meter.tokens(e.tokens); break;
                    case 'turn-end': if (ending) close('ended', ending.reason); break;
                    case 'error': record(records.note(session, `provider: ${e.message}`)); if (e.fatal) close('failed', e.message); break;
                    case 'end': close('ended', e.reason); break;
                    default: break;
                }
                if (closed) return;
            }
        },
        /**
         * Media from the host: { type: audio, format, b64 } | { type: frame, source, b64, mime? } |
         * { type: state, source, text } | { type: dtmf, digits } | { type: text, text, from?, said? } |
         * { type: video, source: camera | screen, on } (a source of `plan.shows`; a frame counts only while its source shows) |
         * { type: unseen, source, why } (a unit's camera whose grant ended: it does not show again in this session).
         */
        input(e) {
            if (closed) return false;
            const now = ports.now();
            switch (e.type) {
                case 'audio': {
                    // A muted microphone sends nothing: the sound is dropped here, never sent to the provider.
                    if (!plan.audio || muted) return false;
                    const bytes = e.format === plan.audio.modelIn ? null : convertAudio(fromBase64(e.b64), e.format, plan.audio.modelIn);
                    sound('heard', plan.audio.modelIn, bytes ?? fromBase64(e.b64));
                    meter.audioIn(audioSeconds(bytes ? bytes.length : (e.b64.length * 3) / 4, plan.audio.modelIn));
                    sendWhenReady(wire.audio(bytes ? toBase64(bytes) : e.b64, plan));
                    return true;
                }
                case 'frame': {
                    if (!plan.fps || !showing.has(e.source) || now - lastFrame < 1000 / plan.fps) return false;
                    lastFrame = now;
                    sendWhenReady(framed(e.b64, e.mime));
                    return true;
                }
                case 'mute': {
                    if (!plan.audio || muted === !!e.on) return false;
                    muted = !!e.on;
                    record(records.mute(session, muted));
                    return true;
                }
                case 'video': {
                    // The person turns a page source on or off in a live session: the model is told, and no new session opens.
                    if (!plan.shows?.includes(e.source) || showing.has(e.source) === !!e.on) return false;
                    if (e.on) { showing.add(e.source); shown = true; lastFrame = -Infinity; }
                    else showing.delete(e.source);
                    const line = e.on ? `[${heardAs} now shows you ${VIDEO_WORDS[e.source]}, as still pictures about ${plan.fps} a second]` : `[${heardAs} stopped showing you ${VIDEO_WORDS[e.source]}]`;
                    record(records.note(session, `${heardAs} ${e.on ? 'shows' : 'stopped showing'} ${VIDEO_WORDS[e.source]}`));
                    sendWhenReady(text(line));
                    return true;
                }
                case 'unseen': {
                    if (!showing.delete(e.source)) return false;
                    record(records.note(session, `${e.source} stopped showing: ${e.why}`));
                    sendWhenReady(text(`[you no longer see ${e.source}: ${e.why}]`));
                    return true;
                }
                case 'state': {
                    // The newest state of a unit, at most hz a second and only when it changed; the loop decides on it.
                    const prev = lastState.get(e.source);
                    if (prev && (prev.text === e.text || now - prev.at < 1000 / (plan.hz ?? 1))) return false;
                    lastState.set(e.source, { text: e.text, at: now }); meter.state();
                    sendWhenReady([...text(`[state of ${e.source} at ${new Date(now).toISOString()}] ${e.text}`), ...(e.decide ? wire.respond() : [])]);
                    return true;
                }
                case 'dtmf':
                    record(records.dtmf(session, e.digits, 'in'));
                    sendWhenReady([...text(`[the caller pressed ${e.digits}]`), ...wire.respond()]);
                    return true;
                case 'text':
                    // A line typed in the thread is in its conversation already (`said`): it is not said twice.
                    if (!e.said) ports.say({ from: e.from ?? heardAs, text: e.text });
                    sendWhenReady([...text(e.text), ...wire.respond()]);
                    return true;
                default: return false;
            }
        },
        /** Ask the model to speak or act now (a call's first words, a loop's tick). */
        respond(line) { if (!closed) sendWhenReady([...(line ? text(line) : []), ...wire.respond()]); },
        /** A note of the session's own (its host's: which account it runs on), in its stream. */
        note(line) { if (!closed) record(records.note(session, line)); },
        /** The host calls this about once a second: the minute cap, the cost cap, the usage record. */
        tick() {
            if (closed) return;
            const now = ports.now();
            meter.elapsed((now - started) / 1000);
            const m = meter.value;
            if (ending && now - ending.at >= 5000) return close('ended', ending.reason);
            const cap = shown && plan.videoMinutes ? Math.min(plan.minutes, plan.videoMinutes) : plan.minutes;
            if (now - started >= cap * 60_000) return close('ended', `the session reached its ${cap} minute cap`);
            if (plan.costMicros && m.costMicros !== null && m.costMicros >= plan.costMicros) return close('ended', 'the session reached its cost cap');
            if (now - lastUsage >= 60_000) { lastUsage = now; record(records.usage(session, m)); }
        },
        close,
    };
}
