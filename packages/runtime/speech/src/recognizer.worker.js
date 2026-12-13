/**
 * The speech model, in a worker of its own (dist-apps/speech/recognizer.js). A read of the open utterance holds
 * onnxruntime's one thread (no cross-origin isolation, ./dictation.js) for as long as it takes; on the page's thread
 * it stopped the page drawing while a person spoke, for seconds on a busy machine.
 *
 * Messages in: { load: base } once, then { id, audio } (16 kHz mono Float32Array). Out: { progress } (the download,
 * 0..1), { ready: true } or { failed } after the load, and { id, text } or { id, failed } for each read.
 */
import { env, pipeline } from '@huggingface/transformers';
import { MODEL } from './model.js';

let asr = null;
async function load(base) {
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    // A path, not a URL: Transformers.js looks a local file up only by path (an http URL counts as remote).
    env.localModelPath = new URL('models/', base).pathname;
    // The default wasm cache loads the runtime's glue as a blob: URL, which script-src 'self' refuses.
    env.useWasmCache = false;
    const ort = env.backends.onnx.wasm;
    ort.wasmPaths = { mjs: new URL('ort/ort-wasm-simd-threaded.asyncify.mjs', base).href, wasm: new URL('ort/ort-wasm-simd-threaded.asyncify.wasm', base).href };
    ort.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency ?? 1) : 1;
    const loaded = new Map();
    // 'basic': onnxruntime-web's extended optimizations refuse this quantized decoder ("Missing required scale").
    return pipeline('automatic-speech-recognition', MODEL.id, {
        revision: MODEL.revision, dtype: 'q8', device: 'wasm', session_options: { graphOptimizationLevel: 'basic' },
        progress_callback: p => {
            if (p.status !== 'progress' || !/\.onnx$/.test(p.file ?? ''))
                return;
            loaded.set(p.file, [p.loaded ?? 0, p.total ?? 0]);
            const [a, b] = [...loaded.values()].reduce(([x, y], [l, t]) => [x + l, y + t], [0, 0]);
            if (b)
                postMessage({ progress: Math.min(1, a / b) });
        },
    });
}
const said = e => ({ name: e?.name ?? 'Error', message: e?.message ?? String(e) });
onmessage = async ({ data }) => {
    if (data.load) {
        try {
            asr = await load(data.load);
            postMessage({ ready: true });
        }
        catch (e) {
            postMessage({ failed: said(e) });
        }
        return;
    }
    try {
        const { text } = await asr(data.audio);
        postMessage({ id: data.id, text });
    }
    catch (e) {
        postMessage({ id: data.id, failed: said(e) });
    }
};
