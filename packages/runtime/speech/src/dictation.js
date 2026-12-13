/**
 * Dictation: the microphone to text, in the page. Moonshine tiny (./model.js) runs on
 * Transformers.js over onnxruntime-web's wasm backend, in a worker (./recognizer.worker.js), so the page keeps drawing
 * while it reads. The model, the runtime and the capture worklet are files of
 * dist-apps/speech/ (`base`): the page's Content-Security-Policy allows its own origin only, and audio never leaves
 * the page.
 *
 * The shell is not cross-origin isolated (its sign-in needs popups: COOP same-origin-allow-popups), so there is no
 * SharedArrayBuffer and onnxruntime runs one thread. Moonshine's own wasm build needs threads, so it is not used here.
 *
 * Moonshine reads a whole utterance, not a stream. While a person speaks, the open utterance is read again about once
 * a second (the words shown so far); a pause or 20 s closes it, and its words are final. An utterance closes when its
 * audio arrives, so what was said while the model loaded is read utterance by utterance, in order.
 */
const RATE = 16000, PAUSE_S = 1.5, MAX_S = 20, AGAIN_S = 1, FLOOR = 0.008;
let recognizer = null;

/**
 * The model, loaded once per page in its worker (./recognizer.worker.js). Resolves to `read(audio)` → { text }.
 * `progress(fraction)`: the model download, 0..1 over its two weight files.
 */
export function loadRecognizer({ base, progress = () => { } }) {
    recognizer ??= new Promise((resolve, reject) => {
        const worker = new Worker(new URL('recognizer.js', base), { type: 'module' });
        const waiting = new Map();
        let seq = 0;
        const failed = f => Object.assign(Error(f.message), { name: f.name });
        const read = audio => new Promise((ok, no) => { const id = ++seq; waiting.set(id, { ok, no }); worker.postMessage({ id, audio }, [audio.buffer]); });
        worker.onmessage = ({ data }) => {
            if (data.progress != null)
                return progress(data.progress);
            if (data.ready)
                return resolve(read);
            if (data.id == null)
                return worker.terminate(), reject(failed(data.failed));
            const w = waiting.get(data.id);
            waiting.delete(data.id);
            data.failed ? w?.no(failed(data.failed)) : w?.ok({ text: data.text });
        };
        worker.onerror = e => { e.preventDefault?.(); const err = Error(e.message || 'the speech worker did not start'); worker.terminate(); reject(err); for (const w of waiting.values()) w.no(err); waiting.clear(); };
        worker.postMessage({ load: base });
    }).catch(e => { recognizer = null; throw e; });
    return recognizer;
}
/** Linear resampling to 16 kHz (the context runs at the device's rate: Firefox will not mix rates). */
function resample(block, from) {
    if (from === RATE)
        return block;
    const out = new Float32Array(Math.floor(block.length * RATE / from)), step = from / RATE;
    for (let i = 0; i < out.length; i++) {
        const x = i * step, j = Math.floor(x), f = x - j;
        out[i] = block[j] * (1 - f) + (block[j + 1] ?? block[j]) * f;
    }
    return out;
}
const rms = a => { let s = 0; for (const v of a) s += v * v; return Math.sqrt(s / (a.length || 1)); };
const join = parts => parts.map(s => s.trim()).filter(Boolean).join(' ');

/**
 * Starts to listen. `onText(text)`: every word heard so far in this session (final and open), each time it changes.
 * `onState(state, detail)`: 'loading' (detail: download fraction or null), 'listening', 'error' (detail: the Error),
 * 'idle' (stopped and every word final). Returns { stop() }; stop reads what is left, then ends in 'idle'.
 */
export function startDictation({ base, onText, onState, audio = true }) {
    let stopped = false, ctx = null, stream = null, node = null, asr = null;
    let open = [], openLen = 0, readLen = 0, spoke = false, quiet = 0, noise = FLOOR, busy = null;
    const final = [];
    let shown = '';
    const show = partial => { const text = join([...final, partial]); if (text !== shown) onText(shown = text); };
    const take = () => { const a = new Float32Array(openLen); let o = 0; for (const b of open) { a.set(b, o); o += b.length; } return a; };
    // A pause or MAX_S closes the open utterance when its audio arrives, whether or not the model is ready: what is said
    // while the model loads is read as the separate utterances it was, not as one long clip (the model garbles one).
    const queue = [];
    const closeOpen = () => { queue.push(take()); open = []; openLen = 0; readLen = 0; spoke = false; quiet = 0; };
    const finish = async audio => { const { text } = await asr(audio); final.push(text); show(''); };
    const partial = async () => { const a = take(); readLen = a.length; const { text } = await asr(a); if (!stopped) show(text); };
    const pump = () => {
        if (!asr || busy || stopped)
            return;
        let job;
        if (queue.length)
            job = finish(queue.shift());
        else if (spoke && openLen - readLen >= AGAIN_S * RATE)
            job = partial();
        else
            return;
        busy = job.catch(e => onState('error', e)).finally(() => { busy = null; pump(); });
    };
    const release = () => { node?.port.close(); node?.disconnect(); stream?.getTracks().forEach(t => t.stop()); void ctx?.close().catch(() => { }); };
    // The microphone opens at once and what is said while the model loads is kept, then read.
    const run = (async () => {
        onState('loading', null);
        const model = loadRecognizer({ base, progress: f => !stopped && onState('loading', f) });
        model.catch(() => { });
        stream = await navigator.mediaDevices.getUserMedia({ audio });
        if (stopped)
            return release();
        ctx = new AudioContext();
        await ctx.audioWorklet.addModule(new URL('capture.js', base).href);
        node = new AudioWorkletNode(ctx, 'commandagi-capture');
        node.port.onmessage = ({ data }) => {
            if (stopped)
                return;
            const block = resample(data, ctx.sampleRate), level = rms(block);
            // The noise floor follows quiet blocks, so a fan or a hum is not speech.
            if (level < noise * 2) noise = Math.max(FLOOR, noise * 0.95 + level * 0.05);
            const voiced = level > noise * 3;
            if (!spoke && !voiced) {
                // Keep a short lead-in so the first word is not cut.
                open = [...open, block].slice(-3);
                openLen = open.reduce((n, b) => n + b.length, 0);
                return;
            }
            spoke = true;
            quiet = voiced ? 0 : quiet + block.length / RATE;
            open.push(block);
            openLen += block.length;
            if (quiet >= PAUSE_S || openLen >= MAX_S * RATE)
                closeOpen();
            pump();
        };
        ctx.createMediaStreamSource(stream).connect(node);
        asr = await model;
        if (!stopped) {
            onState('listening');
            pump();
        }
        return asr;
    })();
    run.catch(e => { stopped = true; release(); onState('error', e); });
    return {
        async stop() {
            if (stopped)
                return;
            stopped = true;
            const ready = await run.catch(() => null);
            release();
            if (!ready)
                return;
            while (busy)
                await busy;
            try {
                while (queue.length)
                    await finish(queue.shift());
                if (spoke)
                    await finish(take());
            }
            catch (e) {
                return onState('error', e);
            }
            onState('idle');
        },
    };
}
