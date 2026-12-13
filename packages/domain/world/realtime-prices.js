/**
 * THE REALTIME MODELS' PRICES (docs/realtime-agents.md § money): rows of the pass-through price catalog
 * (packages/domain/core/src/passthrough-prices.ts spreads them in), kept here as plain data so that a host, which runs
 * no TypeScript, meters at the figures the platform bills. One row per model, `<provider>/realtime/<model>`.
 *
 * Units: per million tokens as a session's meter counts them (`audio-in-mtok` …), or by the session's time
 * (`session-minute`) and its text inputs (`text-message`) where the provider prices that way. `realtimeRates` turns a
 * row into the meter's prices (realtime.js `createMeter`).
 */
const row = (provider, model, usage, rest) => Object.freeze({
    provider, service: `realtime/${model}`, currency: 'USD', marginRule: 'round-up', oneTimeMicros: 0, monthlyMicros: 0,
    usage: Object.freeze(usage.map(u => Object.freeze(u))), source: 'provider-list-price', ...rest,
});
const OPENAI = { checkedAt: '2026-10-15', sourceUrl: 'https://developers.openai.com/api/docs/pricing', confirmed: true };
const gpt = (audioIn, cachedIn, audioOut, textIn, textOut, imageIn) => [
    { unit: 'audio-in-mtok', micros: audioIn }, { unit: 'cached-in-mtok', micros: cachedIn }, { unit: 'audio-out-mtok', micros: audioOut },
    { unit: 'text-in-mtok', micros: textIn }, { unit: 'text-out-mtok', micros: textOut }, { unit: 'image-in-mtok', micros: imageIn },
];

export const REALTIME_PRICES = Object.freeze([
    // Read on OpenAI's pricing page 2026-10-15 (docs/research/realtime-agents.md § OpenAI Realtime API).
    ...['gpt-realtime-2.1', 'gpt-realtime-2'].map(m => row('openai', m, gpt(32e6, 0.4e6, 64e6, 4e6, 24e6, 5e6), { ...OPENAI, note: 'Speech to speech. A person\'s audio is about 600 tokens a minute, the model\'s about 1200.' })),
    ...['gpt-realtime-1.5', 'gpt-realtime'].map(m => row('openai', m, gpt(32e6, 0.4e6, 64e6, 4e6, 16e6, 5e6), { ...OPENAI, note: 'Speech to speech. A person\'s audio is about 600 tokens a minute, the model\'s about 1200.' })),
    ...['gpt-realtime-2.1-mini', 'gpt-realtime-mini'].map(m => row('openai', m, gpt(10e6, 0.3e6, 20e6, 0.6e6, 2.4e6, 0.8e6), { ...OPENAI, note: 'Speech to speech, the smaller model.' })),
    // xAI prices a voice session by its time, not its tokens: its `response.done` carries no usage (2026-10-16).
    row('xai', 'grok-voice-3.0', [{ unit: 'session-minute', micros: 80_000 }, { unit: 'text-message', micros: 4_000 }], {
        checkedAt: '2026-10-16', sourceUrl: 'https://docs.x.ai/docs/models', confirmed: true,
        note: 'Speech to speech $0.08 a minute ($4.80 an hour), and $0.004 a text input. xAI does not say how a part minute is billed: the meter charges each started minute, so it errs high.',
    }),
]);

/** The pass-through row of a realtime model (`provider`, its own model id), or null. */
export const realtimePriceOf = (provider, model) => REALTIME_PRICES.find(r => r.provider === provider && r.service === `realtime/${model}`) ?? null;

const UNITS = Object.freeze({ audioIn: 'audio-in-mtok', audioOut: 'audio-out-mtok', textIn: 'text-in-mtok', textOut: 'text-out-mtok', imageIn: 'image-in-mtok', cachedIn: 'cached-in-mtok', sessionMinute: 'session-minute', textMessage: 'text-message' });
/** A price row as the meter's prices: micro-USD per million tokens, per started session minute, per text input. Units the row does not name are absent. */
export function realtimeRates(priceRow) {
    const out = {};
    for (const [k, unit] of Object.entries(UNITS)) {
        const u = priceRow.usage.find(x => x.unit === unit);
        if (u) out[k] = u.micros;
    }
    return Object.freeze(out);
}
