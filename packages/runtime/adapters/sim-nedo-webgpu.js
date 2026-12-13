/**
 * Native WebGPU WGSL compute backend for NeDO's 113,574-parameter LearnedOptimizer (`sim-nedo.js`).
 *
 * Uses only 5 storage buffers + 1 uniform buffer in a single bind group so it stays comfortably
 * within WebGPU's minimum `maxStorageBuffersPerShaderStage` (8) on every GPU (Apple Silicon,
 * NVIDIA, AMD, Intel, and mobile WebGPU). Automatically falls back to the bit-exact CPU backend
 * (`forwardNedoOptimizer`) when WebGPU is unavailable or disabled.
 */

import { NEDO_TENSOR_NAMES } from '../../domain/world/nedo-weights.js';
import { forwardNedoOptimizer } from '../../domain/world/sim-nedo.js';

const TINY_F32 = 1.1754943508222875e-38;

/** Fixed float32 offsets of all 24 NeDO tensors inside the packed GPU weight buffer (width=96, depth=1). */
export const NEDO_GPU_OFFSETS = Object.freeze({
    enc0W: 0,           // 96 * 9   = 864
    enc0B: 864,         // 96
    enc2W: 960,         // 96 * 96  = 9216
    enc2B: 10176,       // 96
    norm1W: 10272,      // 96
    norm1B: 10368,      // 96
    projW: 10464,       // 96 * 96  = 9216
    projB: 19680,       // 96
    norm2W: 19776,      // 96
    norm2B: 19872,      // 96
    mlp1W: 19968,       // 384 * 96 = 36864
    mlp1B: 56832,       // 384
    mlp2W: 57216,       // 96 * 384 = 36864
    mlp2B: 94080,       // 96
    outNormW: 94176,    // 96
    outNormB: 94272,    // 96
    dir0W: 94368,       // 96 * 96  = 9216
    dir0B: 103584,      // 96
    dir2W: 103680,      // 3 * 96   = 288
    dir2B: 103968,      // 3
    scale0W: 103971,    // 96 * 96  = 9216
    scale0B: 113187,    // 96
    scale2W: 113283,    // 3 * 96   = 288
    scale2B: 113571,    // 3
    total: 113574,
});

/** Pack parsed NeDO weights (width=96, depth=1) into a single contiguous Float32Array matching `NEDO_GPU_OFFSETS`. */
export function packWeightsForGpu(weights) {
    if (weights.width !== 96 || weights.depth !== 1)
        throw Error(`NeDO WebGPU backend expects width=96, depth=1 (got width=${weights.width}, depth=${weights.depth})`);
    const out = new Float32Array(NEDO_GPU_OFFSETS.total);
    let off = 0;
    for (const name of NEDO_TENSOR_NAMES) {
        const t = weights.tensors[name];
        out.set(t, off);
        off += t.length;
    }
    return out;
}

/** WGSL compute shader implementing all 4 passes of the exact 113,574-parameter NeDO LearnedOptimizer. */
export const NEDO_WGSL = /* wgsl */ `
const W: u32 = 96u;
const W4: u32 = 384u;
const SQRT1_2: f32 = 0.7071067811865475;
const MIN_LOG_SCALE: f32 = -20.0;

// Weight offsets in the packed storage buffer (113,574 f32)
const OFF_ENC0_W: u32 = 0u;
const OFF_ENC0_B: u32 = 864u;
const OFF_ENC2_W: u32 = 960u;
const OFF_ENC2_B: u32 = 10176u;
const OFF_NORM1_W: u32 = 10272u;
const OFF_NORM1_B: u32 = 10368u;
const OFF_PROJ_W: u32 = 10464u;
const OFF_PROJ_B: u32 = 19680u;
const OFF_NORM2_W: u32 = 19776u;
const OFF_NORM2_B: u32 = 19872u;
const OFF_MLP1_W: u32 = 19968u;
const OFF_MLP1_B: u32 = 56832u;
const OFF_MLP2_W: u32 = 57216u;
const OFF_MLP2_B: u32 = 94080u;
const OFF_OUTN_W: u32 = 94176u;
const OFF_OUTN_B: u32 = 94272u;
const OFF_DIR0_W: u32 = 94368u;
const OFF_DIR0_B: u32 = 103584u;
const OFF_DIR2_W: u32 = 103680u;
const OFF_DIR2_B: u32 = 103968u;
const OFF_SCL0_W: u32 = 103971u;
const OFF_SCL0_B: u32 = 113187u;
const OFF_SCL2_W: u32 = 113283u;
const OFF_SCL2_B: u32 = 113571u;

struct Params {
    n: u32,
    neighbors_off: u32,
    pinned_off: u32,
    _pad0: u32,
    inv_g_rms: f32,
    inv_us0: f32,
    inv_us1: f32,
    inv_us2: f32,
    log_s0: f32,
    log_s1: f32,
    log_s2: f32,
    _pad1: f32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> weights: array<f32>;
@group(0) @binding(2) var<storage, read> topo: array<i32>;
// io_state layout: [grad(3n), last_grad(3n), last_update(3n), direction(3n), update(3n), h_mean(96), next_log_scale(3)]
@group(0) @binding(3) var<storage, read_write> io_state: array<f32>;
@group(0) @binding(4) var<storage, read_write> hA: array<f32>;
@group(0) @binding(5) var<storage, read_write> hB: array<f32>;

fn soft_clip(v: f32) -> f32 {
    return 10.0 * tanh(v * 0.1);
}

fn silu(x: f32) -> f32 {
    return x / (1.0 + exp(-x));
}

fn erf_approx(x: f32) -> f32 {
    let s = select(1.0, -1.0, x < 0.0);
    let ax = abs(x);
    let t = 1.0 / (1.0 + 0.3275911 * ax);
    let poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    return s * (1.0 - poly * exp(-ax * ax));
}

fn gelu(x: f32) -> f32 {
    return 0.5 * x * (1.0 + erf_approx(x * SQRT1_2));
}

@compute @workgroup_size(64)
fn encode_and_norm1(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    let n = params.n;
    if (i >= n) { return; }

    let n3 = 3u * n;
    let o = 3u * i;
    let is_pin = topo[params.pinned_off + i] != 0;

    var f: array<f32, 9>;
    if (is_pin) {
        for (var k: u32 = 0u; k < 9u; k = k + 1u) { f[k] = 0.0; }
    } else {
        f[0] = soft_clip(io_state[o + 0u] * params.inv_g_rms);
        f[1] = soft_clip(io_state[o + 1u] * params.inv_g_rms);
        f[2] = soft_clip(io_state[o + 2u] * params.inv_g_rms);
        f[3] = soft_clip(io_state[n3 + o + 0u] * params.inv_g_rms);
        f[4] = soft_clip(io_state[n3 + o + 1u] * params.inv_g_rms);
        f[5] = soft_clip(io_state[n3 + o + 2u] * params.inv_g_rms);
        f[6] = soft_clip(io_state[2u * n3 + o + 0u] * params.inv_us0);
        f[7] = soft_clip(io_state[2u * n3 + o + 1u] * params.inv_us1);
        f[8] = soft_clip(io_state[2u * n3 + o + 2u] * params.inv_us2);
    }

    var hid: array<f32, 96>;
    for (var r: u32 = 0u; r < W; r = r + 1u) {
        var acc = weights[OFF_ENC0_B + r];
        let w_off = OFF_ENC0_W + r * 9u;
        for (var c: u32 = 0u; c < 9u; c = c + 1u) {
            acc = acc + weights[w_off + c] * f[c];
        }
        hid[r] = silu(acc);
    }

    let base = i * W;
    var mean: f32 = 0.0;
    for (var r: u32 = 0u; r < W; r = r + 1u) {
        var acc = weights[OFF_ENC2_B + r];
        let w_off = OFF_ENC2_W + r * W;
        for (var c: u32 = 0u; c < W; c = c + 1u) {
            acc = acc + weights[w_off + c] * hid[c];
        }
        hA[base + r] = acc;
        mean = mean + acc;
    }
    mean = mean / f32(W);

    var var_sum: f32 = 0.0;
    for (var c: u32 = 0u; c < W; c = c + 1u) {
        let d = hA[base + c] - mean;
        var_sum = var_sum + d * d;
    }
    let inv_std = 1.0 / sqrt(var_sum / f32(W) + 1e-5);
    for (var c: u32 = 0u; c < W; c = c + 1u) {
        hB[base + c] = (hA[base + c] - mean) * inv_std * weights[OFF_NORM1_W + c] + weights[OFF_NORM1_B + c];
    }
}

@compute @workgroup_size(64)
fn graph_block_and_dir(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    let n = params.n;
    if (i >= n) { return; }

    let base = i * W;
    let start = u32(topo[i]);
    let end = u32(topo[i + 1u]);
    let deg = end - start;
    let inv_deg = select(0.0, 1.0 / f32(deg), deg > 0u);

    var agg: array<f32, 96>;
    for (var c: u32 = 0u; c < W; c = c + 1u) { agg[c] = 0.0; }
    for (var k: u32 = start; k < end; k = k + 1u) {
        let j = u32(topo[params.neighbors_off + k]);
        let j_base = j * W;
        for (var c: u32 = 0u; c < W; c = c + 1u) {
            agg[c] = agg[c] + hB[j_base + c];
        }
    }
    for (var c: u32 = 0u; c < W; c = c + 1u) { agg[c] = agg[c] * inv_deg; }

    // Residual projection into local x
    var x: array<f32, 96>;
    var mean: f32 = 0.0;
    for (var r: u32 = 0u; r < W; r = r + 1u) {
        var acc = weights[OFF_PROJ_B + r];
        let w_off = OFF_PROJ_W + r * W;
        for (var c: u32 = 0u; c < W; c = c + 1u) {
            acc = acc + weights[w_off + c] * agg[c];
        }
        let v = hA[base + r] + acc;
        x[r] = v;
        mean = mean + v;
    }
    mean = mean / f32(W);

    // LayerNorm2
    var var_sum: f32 = 0.0;
    for (var c: u32 = 0u; c < W; c = c + 1u) {
        let d = x[c] - mean;
        var_sum = var_sum + d * d;
    }
    let inv_std2 = 1.0 / sqrt(var_sum / f32(W) + 1e-5);
    var n2: array<f32, 96>;
    for (var c: u32 = 0u; c < W; c = c + 1u) {
        n2[c] = (x[c] - mean) * inv_std2 * weights[OFF_NORM2_W + c] + weights[OFF_NORM2_B + c];
    }

    // MLP1 (96->384) + GELU, then MLP2 (384->96) residual
    var m1: array<f32, 384>;
    for (var r: u32 = 0u; r < W4; r = r + 1u) {
        var acc = weights[OFF_MLP1_B + r];
        let w_off = OFF_MLP1_W + r * W;
        for (var c: u32 = 0u; c < W; c = c + 1u) {
            acc = acc + weights[w_off + c] * n2[c];
        }
        m1[r] = gelu(acc);
    }

    var mean_out: f32 = 0.0;
    for (var r: u32 = 0u; r < W; r = r + 1u) {
        var acc = weights[OFF_MLP2_B + r];
        let w_off = OFF_MLP2_W + r * W4;
        for (var c: u32 = 0u; c < W4; c = c + 1u) {
            acc = acc + weights[w_off + c] * m1[c];
        }
        let v = x[r] + acc;
        x[r] = v;
        mean_out = mean_out + v;
    }
    mean_out = mean_out / f32(W);

    // output_norm -> store in hA for global mean reduction
    var var_out: f32 = 0.0;
    for (var c: u32 = 0u; c < W; c = c + 1u) {
        let d = x[c] - mean_out;
        var_out = var_out + d * d;
    }
    let inv_std_out = 1.0 / sqrt(var_out / f32(W) + 1e-5);
    for (var c: u32 = 0u; c < W; c = c + 1u) {
        let nv = (x[c] - mean_out) * inv_std_out * weights[OFF_OUTN_W + c] + weights[OFF_OUTN_B + c];
        hA[base + c] = nv;
        n2[c] = nv;
    }

    // direction_head: Linear(96->96) -> SiLU -> Linear(96->3) -> tanh
    var dh: array<f32, 96>;
    for (var r: u32 = 0u; r < W; r = r + 1u) {
        var acc = weights[OFF_DIR0_B + r];
        let w_off = OFF_DIR0_W + r * W;
        for (var c: u32 = 0u; c < W; c = c + 1u) {
            acc = acc + weights[w_off + c] * n2[c];
        }
        dh[r] = silu(acc);
    }
    let dir_off = 9u * n + 3u * i;
    for (var d: u32 = 0u; d < 3u; d = d + 1u) {
        var acc = weights[OFF_DIR2_B + d];
        let w_off = OFF_DIR2_W + d * W;
        for (var c: u32 = 0u; c < W; c = c + 1u) {
            acc = acc + weights[w_off + c] * dh[c];
        }
        io_state[dir_off + d] = tanh(acc);
    }
}

@compute @workgroup_size(96)
fn reduce_h_mean(@builtin(global_invocation_id) gid: vec3<u32>) {
    let c = gid.x;
    if (c >= W) { return; }
    let n = params.n;
    var acc: f32 = 0.0;
    for (var i: u32 = 0u; i < n; i = i + 1u) {
        acc = acc + hA[i * W + c];
    }
    let mean_off = 15u * n;
    io_state[mean_off + c] = acc / max(1.0, f32(n));
}

@compute @workgroup_size(1)
fn scale_head(@builtin(global_invocation_id) gid: vec3<u32>) {
    if (gid.x > 0u) { return; }
    let n = params.n;
    let mean_off = 15u * n;
    let ls_off = mean_off + W;

    var sh: array<f32, 96>;
    for (var r: u32 = 0u; r < W; r = r + 1u) {
        var acc = weights[OFF_SCL0_B + r];
        let w_off = OFF_SCL0_W + r * W;
        for (var c: u32 = 0u; c < W; c = c + 1u) {
            acc = acc + weights[w_off + c] * io_state[mean_off + c];
        }
        sh[r] = silu(acc);
    }
    let prev_ls = array<f32, 3>(params.log_s0, params.log_s1, params.log_s2);
    for (var d: u32 = 0u; d < 3u; d = d + 1u) {
        var acc = weights[OFF_SCL2_B + d];
        let w_off = OFF_SCL2_W + d * W;
        for (var c: u32 = 0u; c < W; c = c + 1u) {
            acc = acc + weights[w_off + c] * sh[c];
        }
        let ctrl = 2.0 * tanh(acc * 0.5) - 1.0;
        io_state[ls_off + d] = max(MIN_LOG_SCALE, prev_ls[d] + ctrl);
    }
}

@compute @workgroup_size(64)
fn apply_scale(@builtin(global_invocation_id) gid: vec3<u32>) {
    let i = gid.x;
    let n = params.n;
    if (i >= n) { return; }
    let is_pin = topo[params.pinned_off + i] != 0;
    let ls_off = 15u * n + W;
    let s0 = exp(io_state[ls_off + 0u]);
    let s1 = exp(io_state[ls_off + 1u]);
    let s2 = exp(io_state[ls_off + 2u]);
    let dir_off = 9u * n + 3u * i;
    let upd_off = 12u * n + 3u * i;
    if (is_pin) {
        io_state[upd_off + 0u] = 0.0;
        io_state[upd_off + 1u] = 0.0;
        io_state[upd_off + 2u] = 0.0;
    } else {
        io_state[upd_off + 0u] = s0 * io_state[dir_off + 0u];
        io_state[upd_off + 1u] = s1 * io_state[dir_off + 1u];
        io_state[upd_off + 2u] = s2 * io_state[dir_off + 2u];
    }
}
`;

/** True when the current runtime exposes WebGPU (`navigator.gpu.requestAdapter`). */
export function isWebGpuAvailable() {
    return typeof globalThis !== 'undefined' && typeof globalThis.navigator?.gpu?.requestAdapter === 'function';
}

/**
 * Create a WebGPU compute runner for the 113,574-parameter NeDO LearnedOptimizer.
 * Runs all 5 compute kernels (`encode_and_norm1`, `graph_block_and_dir`, `reduce_h_mean`,
 * `scale_head`, `apply_scale`) in a single command encoder submission per optimizer iteration.
 */
export function createWebGpuNedo(device, weights, graph, pinned) {
    const n = pinned.length;
    const W = weights.width;
    const packedW = packWeightsForGpu(weights);

    const neighborsOff = n + 1;
    const pinnedOff = neighborsOff + graph.neighbors.length;
    const topoData = new Int32Array(pinnedOff + n);
    topoData.set(graph.rowPtr, 0);
    topoData.set(graph.neighbors, neighborsOff);
    for (let i = 0; i < n; i++)
        topoData[pinnedOff + i] = pinned[i] ? 1 : 0;

    const GPUBuf = globalThis.GPUBufferUsage ?? {
        MAP_READ: 0x0001, COPY_SRC: 0x0004, COPY_DST: 0x0008, UNIFORM: 0x0040, STORAGE: 0x0080,
    };

    const paramsBuf = device.createBuffer({ size: 48, usage: GPUBuf.UNIFORM | GPUBuf.COPY_DST });
    const weightsBuf = device.createBuffer({ size: packedW.byteLength, usage: GPUBuf.STORAGE | GPUBuf.COPY_DST });
    const topoBuf = device.createBuffer({ size: topoData.byteLength, usage: GPUBuf.STORAGE | GPUBuf.COPY_DST });
    const ioLen = 15 * n + W + 3;
    const ioBuf = device.createBuffer({ size: ioLen * 4, usage: GPUBuf.STORAGE | GPUBuf.COPY_DST | GPUBuf.COPY_SRC });
    const hABuf = device.createBuffer({ size: n * W * 4, usage: GPUBuf.STORAGE });
    const hBBuf = device.createBuffer({ size: n * W * 4, usage: GPUBuf.STORAGE });
    const readbackSize = (3 * n + W + 3) * 4;
    const readbackBuf = device.createBuffer({ size: readbackSize, usage: GPUBuf.MAP_READ | GPUBuf.COPY_DST });

    device.queue.writeBuffer(weightsBuf, 0, packedW);
    device.queue.writeBuffer(topoBuf, 0, topoData);

    const shader = device.createShaderModule({ code: NEDO_WGSL });
    const GPUShaderStageFlags = globalThis.GPUShaderStage ?? { COMPUTE: 0x0004 };
    const bgl = device.createBindGroupLayout({
        entries: [
            { binding: 0, visibility: GPUShaderStageFlags.COMPUTE, buffer: { type: 'uniform' } },
            { binding: 1, visibility: GPUShaderStageFlags.COMPUTE, buffer: { type: 'read-only-storage' } },
            { binding: 2, visibility: GPUShaderStageFlags.COMPUTE, buffer: { type: 'read-only-storage' } },
            { binding: 3, visibility: GPUShaderStageFlags.COMPUTE, buffer: { type: 'storage' } },
            { binding: 4, visibility: GPUShaderStageFlags.COMPUTE, buffer: { type: 'storage' } },
            { binding: 5, visibility: GPUShaderStageFlags.COMPUTE, buffer: { type: 'storage' } },
        ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
    const mkPipe = entryPoint => device.createComputePipeline({
        layout: pipelineLayout,
        compute: { module: shader, entryPoint },
    });
    const pEncode = mkPipe('encode_and_norm1');
    const pBlock = mkPipe('graph_block_and_dir');
    const pMean = mkPipe('reduce_h_mean');
    const pScale = mkPipe('scale_head');
    const pApply = mkPipe('apply_scale');

    const bindGroup = device.createBindGroup({
        layout: bgl,
        entries: [
            { binding: 0, resource: { buffer: paramsBuf } },
            { binding: 1, resource: { buffer: weightsBuf } },
            { binding: 2, resource: { buffer: topoBuf } },
            { binding: 3, resource: { buffer: ioBuf } },
            { binding: 4, resource: { buffer: hABuf } },
            { binding: 5, resource: { buffer: hBBuf } },
        ],
    });

    const paramsArray = new ArrayBuffer(48);
    const paramsU32 = new Uint32Array(paramsArray);
    const paramsF32 = new Float32Array(paramsArray);
    const uploadSlice = new Float32Array(9 * n);
    const wgVerts = Math.ceil(n / 64);

    return {
        backend: 'webgpu',
        n,
        async step(gradient, history) {
            let peak = 0;
            let freeVerts = 0;
            const n3 = 3 * n;
            for (let i = 0; i < n; i++) {
                const o = 3 * i;
                if (pinned[i]) {
                    uploadSlice[o] = 0; uploadSlice[o + 1] = 0; uploadSlice[o + 2] = 0;
                }
                else {
                    freeVerts++;
                    const g0 = gradient[o], g1 = gradient[o + 1], g2 = gradient[o + 2];
                    uploadSlice[o] = g0; uploadSlice[o + 1] = g1; uploadSlice[o + 2] = g2;
                    peak = Math.max(peak, Math.abs(g0), Math.abs(g1), Math.abs(g2));
                }
            }
            const invPeak = peak > 0 ? 1.0 / peak : 1.0;
            let sumSq = 0;
            for (let i = 0; i < n3; i++) {
                const s = uploadSlice[i] * invPeak;
                sumSq += s * s;
            }
            const gRms = Math.max(TINY_F32, peak * Math.sqrt(Math.max(TINY_F32, sumSq / Math.max(1, freeVerts * 3))));
            uploadSlice.set(history.lastGrad, n3);
            uploadSlice.set(history.lastUpdate, 2 * n3);

            paramsU32[0] = n;
            paramsU32[1] = neighborsOff;
            paramsU32[2] = pinnedOff;
            paramsU32[3] = 0;
            paramsF32[4] = 1.0 / gRms;
            paramsF32[5] = 1.0 / Math.max(TINY_F32, Math.exp(history.logScale[0]));
            paramsF32[6] = 1.0 / Math.max(TINY_F32, Math.exp(history.logScale[1]));
            paramsF32[7] = 1.0 / Math.max(TINY_F32, Math.exp(history.logScale[2]));
            paramsF32[8] = history.logScale[0];
            paramsF32[9] = history.logScale[1];
            paramsF32[10] = history.logScale[2];
            paramsF32[11] = 0;

            device.queue.writeBuffer(paramsBuf, 0, paramsArray);
            device.queue.writeBuffer(ioBuf, 0, uploadSlice);

            const enc = device.createCommandEncoder();
            const runPass = (pipe, x) => {
                const pass = enc.beginComputePass();
                pass.setPipeline(pipe);
                pass.setBindGroup(0, bindGroup);
                pass.dispatchWorkgroups(x);
                pass.end();
            };
            runPass(pEncode, wgVerts);
            runPass(pBlock, wgVerts);
            runPass(pMean, 1);
            runPass(pScale, 1);
            runPass(pApply, wgVerts);
            enc.copyBufferToBuffer(ioBuf, 12 * n * 4, readbackBuf, 0, readbackSize);
            device.queue.submit([enc.finish()]);

            const MAP_READ = globalThis.GPUMapMode?.READ ?? 1;
            await readbackBuf.mapAsync(MAP_READ);
            const mapped = new Float32Array(readbackBuf.getMappedRange());
            const update = mapped.slice(0, 3 * n);
            const nextLogScale = mapped.slice(3 * n + W, 3 * n + W + 3);
            readbackBuf.unmap();
            return { update, rawGrad: uploadSlice.slice(0, n3), nextLogScale };
        },
        destroy() {
            paramsBuf.destroy();
            weightsBuf.destroy();
            topoBuf.destroy();
            ioBuf.destroy();
            hABuf.destroy();
            hBBuf.destroy();
            readbackBuf.destroy();
        },
    };
}

/**
 * Create a machine-independent NeDO optimizer runner: selects native WebGPU when available and requested,
 * otherwise falls back transparently to the deterministic CPU solver (`forwardNedoOptimizer`).
 */
export async function createNedoBackend({ weights, graph, pinned, preferGpu = true, device = null }) {
    if (preferGpu) {
        let gpuDevice = device;
        if (!gpuDevice && isWebGpuAvailable()) {
            try {
                const adapter = await globalThis.navigator.gpu.requestAdapter();
                if (adapter)
                    gpuDevice = await adapter.requestDevice();
            }
            catch {
                gpuDevice = null;
            }
        }
        if (gpuDevice)
            return createWebGpuNedo(gpuDevice, weights, graph, pinned);
    }
    return {
        backend: 'cpu',
        n: pinned.length,
        async step(gradient, history) {
            const res = forwardNedoOptimizer(weights, gradient, pinned, graph, history);
            return {
                update: res.update.slice(),
                rawGrad: res.rawGrad.slice(),
                nextLogScale: res.nextLogScale.slice(),
            };
        },
        destroy() {},
    };
}
