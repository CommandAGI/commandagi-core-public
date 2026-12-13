/**
 * NeDO (Neural Deformable Optimizer, Zhou et al. 2026, Apache-2.0) compact Float16 weight pack loader.
 *
 * Binary layout (little-endian, written by scripts/workbench/nedo-export-weights.py):
 *   - Magic: 4 bytes "NEDO"
 *   - Version: uint32 (1)
 *   - Width: uint32 (96)
 *   - Depth: uint32 (1)
 *   - Initial scale: float32 (1e-4)
 *   - Tensor count: uint32 (24)
 *   - Header JSON byte length: uint32, followed by UTF-8 JSON metadata, padded to 4-byte alignment
 *   - Raw IEEE-754 float16 weights (little-endian) for all parameters (113,574 params = 227,148 bytes)
 *
 * Pure JS, zero static Node imports so browser bundles incur 0 bytes of embedded weights.
 * In Node/headless hosts, `getNedoWeights()` lazily reads the bundled `assets/nedo-2026-12-05.f16.bin` on first use.
 * In browsers, call `await loadNedoWeights(url)` once before running a `solver: "nedo"` particle set, or pass
 * parsed weights directly via `registerNedoWeights(weights)`.
 */

export const NEDO_WEIGHT_FILE = 'nedo-2026-12-05.f16.bin';

export const NEDO_TENSOR_NAMES = Object.freeze([
    'input_encoder.0.weight', 'input_encoder.0.bias',
    'input_encoder.2.weight', 'input_encoder.2.bias',
    'blocks.0.norm1.weight', 'blocks.0.norm1.bias',
    'blocks.0.projection.weight', 'blocks.0.projection.bias',
    'blocks.0.norm2.weight', 'blocks.0.norm2.bias',
    'blocks.0.mlp.0.weight', 'blocks.0.mlp.0.bias',
    'blocks.0.mlp.2.weight', 'blocks.0.mlp.2.bias',
    'output_norm.weight', 'output_norm.bias',
    'direction_head.0.weight', 'direction_head.0.bias',
    'direction_head.2.weight', 'direction_head.2.bias',
    'scale_head.0.weight', 'scale_head.0.bias',
    'scale_head.2.weight', 'scale_head.2.bias',
]);

/** Decode one IEEE-754 binary16 (uint16) to JS number (float32 value). */
export function decodeFloat16(h) {
    const s = (h & 0x8000) ? -1 : 1;
    const e = (h >> 10) & 0x1f;
    const m = h & 0x03ff;
    if (e === 0)
        return s * Math.pow(2, -14) * (m / 1024);
    if (e === 31)
        return m ? NaN : s * Infinity;
    return s * Math.pow(2, e - 15) * (1 + m / 1024);
}

/**
 * Parse a `nedo-*.f16.bin` ArrayBuffer or Uint8Array into Float32Arrays keyed by PyTorch tensor name,
 * plus convenient pre-bound layer handles for fast CPU and WebGPU inference.
 */
export function parseNedoWeights(input) {
    const bytes = input instanceof Uint8Array
        ? input
        : input instanceof ArrayBuffer
            ? new Uint8Array(input)
            : ArrayBuffer.isView(input)
                ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
                : null;
    if (!bytes || bytes.byteLength < 28)
        throw Error('NeDO weights: invalid or truncated binary buffer');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x44 || bytes[3] !== 0x4f)
        throw Error('NeDO weights: bad magic (expected "NEDO")');
    const version = view.getUint32(4, true);
    if (version !== 1)
        throw Error(`NeDO weights: unsupported version ${version}`);
    const width = view.getUint32(8, true);
    const depth = view.getUint32(12, true);
    const initialScale = view.getFloat32(16, true);
    const tensorCount = view.getUint32(20, true);
    const headerLen = view.getUint32(24, true);
    const headerEnd = 28 + headerLen;
    const pad = (4 - (headerLen % 4)) % 4;
    const dataOffset = headerEnd + pad;
    if (dataOffset > bytes.byteLength)
        throw Error('NeDO weights: truncated header');
    const meta = JSON.parse(new TextDecoder('utf-8').decode(bytes.subarray(28, headerEnd)));
    if (!Array.isArray(meta.tensors) || meta.tensors.length !== tensorCount)
        throw Error('NeDO weights: tensor table mismatch');

    const tensors = Object.create(null);
    const shapes = Object.create(null);
    let totalParams = 0;
    for (const t of meta.tensors) {
        const startByte = dataOffset + t.offset * 2;
        const endByte = startByte + t.count * 2;
        if (endByte > bytes.byteLength)
            throw Error(`NeDO weights: truncated tensor ${t.name}`);
        const arr = new Float32Array(t.count);
        for (let i = 0; i < t.count; i++)
            arr[i] = decodeFloat16(view.getUint16(startByte + i * 2, true));
        tensors[t.name] = arr;
        shapes[t.name] = Object.freeze([...t.shape]);
        totalParams += t.count;
    }

    for (const name of NEDO_TENSOR_NAMES)
        if (!tensors[name])
            throw Error(`NeDO weights: missing tensor ${name}`);

    const blocks = [];
    for (let b = 0; b < depth; b++) {
        const p = `blocks.${b}`;
        blocks.push(Object.freeze({
            norm1W: tensors[`${p}.norm1.weight`],
            norm1B: tensors[`${p}.norm1.bias`],
            projW: tensors[`${p}.projection.weight`],
            projB: tensors[`${p}.projection.bias`],
            norm2W: tensors[`${p}.norm2.weight`],
            norm2B: tensors[`${p}.norm2.bias`],
            mlp1W: tensors[`${p}.mlp.0.weight`],
            mlp1B: tensors[`${p}.mlp.0.bias`],
            mlp2W: tensors[`${p}.mlp.2.weight`],
            mlp2B: tensors[`${p}.mlp.2.bias`],
        }));
    }

    return Object.freeze({
        version,
        width,
        depth,
        initialScale,
        params: totalParams,
        license: meta.license ?? 'Apache-2.0',
        source: meta.source ?? 'https://github.com/zhojyu/nedo',
        sourceSha256: meta.source_sha256 ?? null,
        tensors: Object.freeze(tensors),
        shapes: Object.freeze(shapes),
        enc0W: tensors['input_encoder.0.weight'],
        enc0B: tensors['input_encoder.0.bias'],
        enc2W: tensors['input_encoder.2.weight'],
        enc2B: tensors['input_encoder.2.bias'],
        blocks: Object.freeze(blocks),
        outNormW: tensors['output_norm.weight'],
        outNormB: tensors['output_norm.bias'],
        dir0W: tensors['direction_head.0.weight'],
        dir0B: tensors['direction_head.0.bias'],
        dir2W: tensors['direction_head.2.weight'],
        dir2B: tensors['direction_head.2.bias'],
        scale0W: tensors['scale_head.0.weight'],
        scale0B: tensors['scale_head.0.bias'],
        scale2W: tensors['scale_head.2.weight'],
        scale2B: tensors['scale_head.2.bias'],
    });
}

let cachedWeights = null;

/** Register parsed NeDO weights (or a raw ArrayBuffer/Uint8Array) for synchronous `getNedoWeights()` lookup. */
export function registerNedoWeights(weightsOrBuffer) {
    if (!weightsOrBuffer) {
        cachedWeights = null;
        return null;
    }
    cachedWeights = weightsOrBuffer.tensors ? weightsOrBuffer : parseNedoWeights(weightsOrBuffer);
    return cachedWeights;
}

/**
 * Return the active NeDO weights synchronously.
 * In Node/headless environments, automatically loads `assets/nedo-2026-12-05.f16.bin` on first call without any
 * static Node import (keeping browser bundles free of weight bytes).
 */
export function getNedoWeights() {
    if (cachedWeights)
        return cachedWeights;
    const proc = typeof globalThis !== 'undefined' ? globalThis.process : undefined;
    const getBuiltin = proc && typeof proc.getBuiltinModule === 'function' ? proc.getBuiltinModule.bind(proc) : null;
    if (getBuiltin) {
        try {
            const fs = getBuiltin('node:fs');
            const url = getBuiltin('node:url');
            const filePath = url.fileURLToPath(new URL(`./assets/${NEDO_WEIGHT_FILE}`, import.meta.url));
            const raw = fs.readFileSync(filePath);
            cachedWeights = parseNedoWeights(raw);
            return cachedWeights;
        }
        catch {
            // Fall through to null so caller can provide a helpful message or load asynchronously.
        }
    }
    return null;
}

/**
 * Load NeDO weights asynchronously (browser `fetch` or Node filesystem) and register them globally.
 * @param {string | URL} [url] Optional URL or path to a `nedo-*.f16.bin` pack.
 */
export async function loadNedoWeights(url) {
    if (!url && cachedWeights)
        return cachedWeights;
    const resolved = url ?? new URL(`./assets/${NEDO_WEIGHT_FILE}`, import.meta.url);
    if (typeof resolved === 'string' || resolved instanceof URL) {
        const href = String(resolved);
        if (href.startsWith('file://') || !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) {
            const proc = typeof globalThis !== 'undefined' ? globalThis.process : undefined;
            const getBuiltin = proc && typeof proc.getBuiltinModule === 'function' ? proc.getBuiltinModule.bind(proc) : null;
            if (getBuiltin) {
                const fs = getBuiltin('node:fs');
                const urlMod = getBuiltin('node:url');
                const filePath = href.startsWith('file://') ? urlMod.fileURLToPath(href) : href;
                return registerNedoWeights(fs.readFileSync(filePath));
            }
        }
        const res = await fetch(href);
        if (!res.ok)
            throw Error(`NeDO weights: fetch ${href} failed (${res.status})`);
        return registerNedoWeights(await res.arrayBuffer());
    }
    throw Error('NeDO weights: url must be a string or URL');
}
