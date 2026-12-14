/**
 * NeDO (Neural Deformable Optimizer, Zhou et al. 2026, Apache-2.0) + Planar-DAT deformable solver.
 *
 * Pure deterministic JS (typed arrays, no DOM, no network) running the exact 113,574-parameter
 * LearnedOptimizer graph neural network (`nedo-weights.js`) over analytical SI energy gradients:
 *   - Implicit Euler inertia + Z-up gravity + external loads
 *   - Cloth: C^1-extended area-preserving membrane stretching, Grinspun discrete dihedral hinge
 *     bending (+ optional plastic yield), stitching seams, brittle fracture/tearing
 *   - Soft bodies: volumetric Stable Neo-Hookean tetrahedral elasticity (5-tet alternating Kuhn
 *     decomposition or custom tet mesh) + optional brittle fracture
 *   - Contact: C^2 cubic contact barrier + C^1 smoothed Coulomb friction against the ground plane,
 *     walls, exact rigid-body shapes (sphere, box, capsule, cylinder, hull, mesh), and VT/EE
 *     self- and multi-layer contact
 *   - Penetration-free projection: exact Planar-DAT (Divide and Truncate) separating planes,
 *     velocity-weighted division planes, per-vertex step truncation, and sphere motion-budget
 *     contact snapshot refresh
 *
 * All persistent state lives in plain objects + TypedArrays on `set.nedo` (and `set.cloth` for
 * cloth force/contact records) so `sim-snapshot.js` captures and restores byte-for-byte.
 */

import { getNedoWeights } from './nedo-weights.js';
import { DEFAULT_FABRIC, clothTriangles, clothPins, clothEdges, clothForces, stretchPair, tensionCurve, triangleCollider } from './sim-cloth.js';

const TINY_F32 = 1.1754943508222875e-38;
const MIN_LOG_SCALE = -20.0;
const SQRT1_2 = Math.SQRT1_2;
const SMALL_LEN_EPS = 1e-9;
const SEPARATION_EPS = 1e-6;
const FP32_EPS = 1.1920929e-7;
const ULP_FACTOR = 4.0;
const DAT_MARGIN_SCALE = 1.0 / 0.94;
const STANDARD_GRAVITY = 9.80665;

export const NEDO_DEFAULTS = Object.freeze({
    iterations: 24,
    dat: true,
    query_radius: 0.02,
    dat_gamma: 0.85,
    contact_radius: 0.002,
    contact_stiffness: 1000.0,
    body_contact_radius: 0.002,
    body_contact_stiffness: 2000.0,
    friction_eps: 0.01,
    damping_rate: 0.0,
    filter_rings: 2,
    edge_eps: 1e-5,
    stitch_stiffness: 1e4,
    young_modulus: 1e5,
    poisson_ratio: 0.4,
    density: 1000.0,
    step_hz: 0,
});

// Reusable non-serialized scratch buffers keyed by `set.nedo` (never serialized by sim-snapshot.js).
const scratchCache = new WeakMap();

// ---- Math primitives ------------------------------------------------------------------------------------------------

/** Abramowitz & Stegun 7.1.26 error function (max error < 1.5e-7, exact for float32 GELU). */
export function erf(x) {
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x);
    const t = 1.0 / (1.0 + 0.3275911 * ax);
    const y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
    return sign * y;
}

const silu = x => x / (1.0 + Math.exp(-x));
const gelu = x => 0.5 * x * (1.0 + erf(x * SQRT1_2));
const softClip = x => 10.0 * Math.tanh(x / 10.0);
const separationEps = scale => Math.max(SEPARATION_EPS, ULP_FACTOR * FP32_EPS * scale);

function rotateVec(q, x, y, z, out) {
    const tx = 2 * (q[1] * z - q[2] * y);
    const ty = 2 * (q[2] * x - q[0] * z);
    const tz = 2 * (q[0] * y - q[1] * x);
    out[0] = x + q[3] * tx + q[1] * tz - q[2] * ty;
    out[1] = y + q[3] * ty + q[2] * tx - q[0] * tz;
    out[2] = z + q[3] * tz + q[0] * ty - q[1] * tx;
    return out;
}

// ---- Mesh graph & topological ring exclusion ------------------------------------------------------------------------

/**
 * Build NeDO's CSR adjacency graph with bidirectional edges + self-loops (matching `MeshGraph.build` in network.py).
 * `edges` is a flat Int32Array of pairs [a0, b0, a1, b1, ...]; optional `activeEdges` filters broken edges.
 */
export function buildNedoGraph(numVerts, edges, activeEdges = null, extraEdges = null) {
    const counts = new Int32Array(numVerts);
    // Self-loops
    counts.fill(1);
    const nE = edges.length / 2;
    for (let e = 0; e < nE; e++) {
        if (activeEdges && !activeEdges[e])
            continue;
        const a = edges[2 * e], b = edges[2 * e + 1];
        if (a === b)
            continue;
        counts[a]++;
        counts[b]++;
    }
    if (extraEdges) {
        for (let e = 0; e < extraEdges.length; e += 2) {
            const a = extraEdges[e], b = extraEdges[e + 1];
            if (a >= 0 && b >= 0 && a < numVerts && b < numVerts && a !== b) {
                counts[a]++;
                counts[b]++;
            }
        }
    }
    const rowPtr = new Int32Array(numVerts + 1);
    for (let i = 0; i < numVerts; i++)
        rowPtr[i + 1] = rowPtr[i] + counts[i];
    const neighbors = new Int32Array(rowPtr[numVerts]);
    const cursor = rowPtr.slice(0, numVerts);
    for (let i = 0; i < numVerts; i++)
        neighbors[cursor[i]++] = i;
    for (let e = 0; e < nE; e++) {
        if (activeEdges && !activeEdges[e])
            continue;
        const a = edges[2 * e], b = edges[2 * e + 1];
        if (a === b)
            continue;
        neighbors[cursor[a]++] = b;
        neighbors[cursor[b]++] = a;
    }
    if (extraEdges) {
        for (let e = 0; e < extraEdges.length; e += 2) {
            const a = extraEdges[e], b = extraEdges[e + 1];
            if (a >= 0 && b >= 0 && a < numVerts && b < numVerts && a !== b) {
                neighbors[cursor[a]++] = b;
                neighbors[cursor[b]++] = a;
            }
        }
    }
    // Sort each row for deterministic neighbor mean summation order.
    for (let i = 0; i < numVerts; i++)
        neighbors.subarray(rowPtr[i], rowPtr[i + 1]).sort();
    return { rowPtr, neighbors };
}

/** Build k-ring topological exclusion table (CSR) so adjacent vertices/faces/edges never self-collide. */
function buildExclusionRings(numVerts, graph, rings) {
    if (rings <= 0) {
        const rowPtr = new Int32Array(numVerts + 1);
        for (let i = 0; i < numVerts; i++)
            rowPtr[i + 1] = i + 1;
        const verts = new Int32Array(numVerts);
        for (let i = 0; i < numVerts; i++)
            verts[i] = i;
        return { exclRowPtr: rowPtr, exclVerts: verts };
    }
    const rowPtr = new Int32Array(numVerts + 1);
    const all = [];
    const seen = new Int32Array(numVerts).fill(-1);
    const frontier = [];
    const nextFrontier = [];
    const { rowPtr: gPtr, neighbors: gNb } = graph;
    for (let i = 0; i < numVerts; i++) {
        seen[i] = i;
        frontier.length = 0;
        frontier.push(i);
        const start = all.length;
        all.push(i);
        for (let r = 0; r < rings; r++) {
            nextFrontier.length = 0;
            for (let fi = 0; fi < frontier.length; fi++) {
                const u = frontier[fi];
                for (let k = gPtr[u], end = gPtr[u + 1]; k < end; k++) {
                    const v = gNb[k];
                    if (seen[v] !== i) {
                        seen[v] = i;
                        all.push(v);
                        nextFrontier.push(v);
                    }
                }
            }
            frontier.length = 0;
            for (let ni = 0; ni < nextFrontier.length; ni++)
                frontier.push(nextFrontier[ni]);
            if (!frontier.length)
                break;
        }
        rowPtr[i] = start;
    }
    rowPtr[numVerts] = all.length;
    const exclVerts = Int32Array.from(all);
    for (let i = 0; i < numVerts; i++)
        exclVerts.subarray(rowPtr[i], rowPtr[i + 1]).sort();
    return { exclRowPtr: rowPtr, exclVerts };
}

function isExcluded(exclRowPtr, exclVerts, a, b) {
    let lo = exclRowPtr[a], hi = exclRowPtr[a + 1] - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const v = exclVerts[mid];
        if (v === b)
            return true;
        if (v < b)
            lo = mid + 1;
        else
            hi = mid - 1;
    }
    return false;
}

// ---- Exact 113,574-param LearnedOptimizer CPU forward pass ----------------------------------------------------------

function getOptimizerScratch(key, n, width) {
    let s = key ? scratchCache.get(key) : null;
    if (!s || s.n !== n || s.width !== width) {
        s = {
            n,
            width,
            rawGrad: new Float32Array(3 * n),
            feat: new Float32Array(9 * n),
            hA: new Float32Array(n * width),
            hB: new Float32Array(n * width),
            hC: new Float32Array(n * width),
            mlp: new Float32Array(16 * width),
            hMean: new Float32Array(width),
            scaleHid: new Float32Array(width),
            update: new Float32Array(3 * n),
            grad: new Float64Array(3 * n),
            inertial: new Float64Array(3 * n),
            candidate: new Float64Array(3 * n),
            proposed: new Float64Array(3 * n),
            vStart: new Float64Array(3 * n),
            contactF: new Float64Array(3 * n),
            contactN: new Float64Array(3 * n),
            contactTouch: new Int32Array(n),
            // DAT scratch
            disp: new Float64Array(3 * n),
            fractions: new Float64Array(n),
            vertLo: new Float64Array(3 * n),
            vertHi: new Float64Array(3 * n),
            faceLo: null,
            faceHi: null,
            edgeLo: null,
            edgeHi: null,
        };
        if (key)
            scratchCache.set(key, s);
    }
    return s;
}

// Reuse four rows of each weight matrix across four cloth vertices.
// Dot products keep their original summation order and double precision
// until the original float32 store, including the unrounded GELU input.
function denseTile(x, xBase, inputs, weights, bias, y, yBase, rows, count, operation) {
    const put = (i, z) => {
        if (operation === 'add') y[i] += z;
        else if (operation === 'gelu') y[i] = gelu(z);
        else if (operation === 'silu') y[i] = silu(z);
        else y[i] = z;
    };
    const x1 = xBase + inputs, x2 = x1 + inputs, x3 = x2 + inputs;
    let r = 0;
    if (count === 4) {
        for (; r + 3 < rows; r += 4) {
            const w0 = r * inputs, w1 = w0 + inputs, w2 = w1 + inputs, w3 = w2 + inputs;
            let a0 = bias[r], a1 = bias[r+1], a2 = bias[r+2], a3 = bias[r+3];
            let b0 = a0, b1 = a1, b2 = a2, b3 = a3;
            let c0 = a0, c1 = a1, c2 = a2, c3 = a3;
            let d0 = a0, d1 = a1, d2 = a2, d3 = a3;
            for (let k = 0; k < inputs; k++) {
                const u = weights[w0+k], v = weights[w1+k], w = weights[w2+k], t = weights[w3+k];
                const a = x[xBase+k], b = x[x1+k], c = x[x2+k], d = x[x3+k];
                a0 += u*a; a1 += v*a; a2 += w*a; a3 += t*a;
                b0 += u*b; b1 += v*b; b2 += w*b; b3 += t*b;
                c0 += u*c; c1 += v*c; c2 += w*c; c3 += t*c;
                d0 += u*d; d1 += v*d; d2 += w*d; d3 += t*d;
            }
            const i = yBase+r, j = i+rows, k = j+rows, l = k+rows;
            put(i,a0); put(i+1,a1); put(i+2,a2); put(i+3,a3);
            put(j,b0); put(j+1,b1); put(j+2,b2); put(j+3,b3);
            put(k,c0); put(k+1,c1); put(k+2,c2); put(k+3,c3);
            put(l,d0); put(l+1,d1); put(l+2,d2); put(l+3,d3);
        }
    }
    const start = r;
    for (let i = 0; i < count; i++) {
        const input = xBase+i*inputs;
        for (let r = start; r < rows; r++) {
            const off = r*inputs;
            let z = bias[r];
            for (let c = 0; c < inputs; c++)
                z += weights[off+c] * x[input+c];
            put(yBase+i*rows+r, z);
        }
    }
}

/**
 * Exact 1:1 CPU forward pass of NeDO's `LearnedOptimizer` (`nedo/nn/network.py`).
 *
 * @param {object} weights Parsed weights from `getNedoWeights()` / `parseNedoWeights()`.
 * @param {Float32Array | Float64Array} gradient Per-vertex energy gradient [3 * n].
 * @param {Uint8Array} pinned Per-vertex pin mask [n] (1 = pinned, 0 = free).
 * @param {{ rowPtr: Int32Array, neighbors: Int32Array }} graph CSR adjacency with self-loops.
 * @param {{ lastGrad: Float32Array, lastUpdate: Float32Array, logScale: Float32Array }} history Optimizer history (not mutated).
 * @param {object} [scratch] Optional reusable scratch buffer.
 * @returns {{ update: Float32Array, rawGrad: Float32Array, nextLogScale: Float32Array }}
 */
export function forwardNedoOptimizer(weights, gradient, pinned, graph, history, scratch = null) {
    const n = pinned.length;
    const W = weights.width;
    const W4 = 4 * W;
    const sc = scratch ?? getOptimizerScratch(null, n, W);
    // Accommodate callers reusing a pre-tiling scratch object.
    if (sc.mlp.length < W4 * 4) sc.mlp = new Float32Array(W4 * 4);
    const { rawGrad, feat, hA, hB, hC, mlp, hMean, scaleHid, update } = sc;

    // 1. Mask pinned gradient & compute peak-scaled free RMS (exact `free_rms` in network.py)
    let peak = 0;
    let freeVerts = 0;
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        if (pinned[i]) {
            rawGrad[o] = 0;
            rawGrad[o + 1] = 0;
            rawGrad[o + 2] = 0;
        }
        else {
            freeVerts++;
            const g0 = gradient[o], g1 = gradient[o + 1], g2 = gradient[o + 2];
            rawGrad[o] = g0;
            rawGrad[o + 1] = g1;
            rawGrad[o + 2] = g2;
            const a0 = Math.abs(g0), a1 = Math.abs(g1), a2 = Math.abs(g2);
            if (a0 > peak) peak = a0;
            if (a1 > peak) peak = a1;
            if (a2 > peak) peak = a2;
        }
    }
    const invPeak = peak > 0 ? 1.0 / peak : 1.0;
    let sumSq = 0;
    for (let i = 0; i < 3 * n; i++) {
        const s = rawGrad[i] * invPeak;
        sumSq += s * s;
    }
    const freeCount = Math.max(1, freeVerts * 3);
    const gRms = Math.max(TINY_F32, peak * Math.sqrt(Math.max(TINY_F32, sumSq / freeCount)));
    const invGRms = 1.0 / gRms;

    const us0 = 1.0 / Math.max(TINY_F32, Math.exp(history.logScale[0]));
    const us1 = 1.0 / Math.max(TINY_F32, Math.exp(history.logScale[1]));
    const us2 = 1.0 / Math.max(TINY_F32, Math.exp(history.logScale[2]));
    const { lastGrad, lastUpdate } = history;

    // 2. Node features [n, 9] + input_encoder: Linear(9->W) -> SiLU -> Linear(W->W)
    const { enc0W, enc0B, enc2W, enc2B } = weights;
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        const f = 9 * i;
        const isPin = pinned[i] !== 0;
        feat[f] = softClip(rawGrad[o] * invGRms);
        feat[f + 1] = softClip(rawGrad[o + 1] * invGRms);
        feat[f + 2] = softClip(rawGrad[o + 2] * invGRms);
        feat[f + 3] = isPin ? 0 : softClip(lastGrad[o] * invGRms);
        feat[f + 4] = isPin ? 0 : softClip(lastGrad[o + 1] * invGRms);
        feat[f + 5] = isPin ? 0 : softClip(lastGrad[o + 2] * invGRms);
        feat[f + 6] = isPin ? 0 : softClip(lastUpdate[o] * us0);
        feat[f + 7] = isPin ? 0 : softClip(lastUpdate[o + 1] * us1);
        feat[f + 8] = isPin ? 0 : softClip(lastUpdate[o + 2] * us2);

        // Layer 0: 9 -> W + SiLU
        const base = i * W;
        const f0 = feat[f], f1 = feat[f + 1], f2 = feat[f + 2],
              f3 = feat[f + 3], f4 = feat[f + 4], f5 = feat[f + 5],
              f6 = feat[f + 6], f7 = feat[f + 7], f8 = feat[f + 8];
        for (let r = 0; r < W; r++) {
            const wOff = r * 9;
            const z = enc0B[r]
                + enc0W[wOff] * f0 + enc0W[wOff + 1] * f1 + enc0W[wOff + 2] * f2
                + enc0W[wOff + 3] * f3 + enc0W[wOff + 4] * f4 + enc0W[wOff + 5] * f5
                + enc0W[wOff + 6] * f6 + enc0W[wOff + 7] * f7 + enc0W[wOff + 8] * f8;
            hB[base+r] = silu(z);
        }
    }
    for (let i = 0; i < n; i += 4)
        denseTile(hB, i*W, W, enc2W, enc2B, hA, i*W, W, Math.min(4,n-i), 'linear');

    // 3. MeanGraphBlock(s)
    const { rowPtr, neighbors } = graph;
    for (let bi = 0; bi < weights.blocks.length; bi++) {
        const blk = weights.blocks[bi];
        const { norm1W, norm1B, projW, projB, norm2W, norm2B, mlp1W, mlp1B, mlp2W, mlp2B } = blk;

        // LayerNorm1(hA) -> hB
        for (let i = 0; i < n; i++) {
            const base = i * W;
            let mean = 0;
            for (let c = 0; c < W; c++) mean += hA[base + c];
            mean /= W;
            let v = 0;
            for (let c = 0; c < W; c++) {
                const d = hA[base + c] - mean;
                v += d * d;
            }
            const invStd = 1.0 / Math.sqrt(v / W + 1e-5);
            for (let c = 0; c < W; c++)
                hB[base + c] = (hA[base + c] - mean) * invStd * norm1W[c] + norm1B[c];
        }

        // Neighbor mean(hB) -> hC, then hA += projection(hC), then LayerNorm2 + MLP residual
        for (let i = 0; i < n; i++) {
            const base = i * W;
            const start = rowPtr[i], end = rowPtr[i + 1];
            const deg = end - start;
            const invDeg = deg > 0 ? 1.0 / deg : 0.0;
            for (let c = 0; c < W; c++) hC[base + c] = 0;
            for (let k = start; k < end; k++) {
                const jBase = neighbors[k] * W;
                for (let c = 0; c < W; c++)
                    hC[base + c] += hB[jBase + c];
            }
            for (let c = 0; c < W; c++) hC[base + c] *= invDeg;

        }
        // Reuse the completed neighbor buffer for the second normalization.
        for (let first = 0; first < n; first += 4) {
            const count = Math.min(4, n - first), offset = first * W;
            denseTile(hC, offset, W, projW, projB, hA, offset, W, count, 'add');
            for (let i = first; i < first + count; i++) {
                const base = i * W;
                let mean = 0;
                for (let c = 0; c < W; c++) mean += hA[base + c];
                mean /= W;
                let v = 0;
                for (let c = 0; c < W; c++) {
                    const d = hA[base + c] - mean;
                    v += d * d;
                }
                const invStd = 1.0 / Math.sqrt(v / W + 1e-5);
                for (let c = 0; c < W; c++)
                    hC[base + c] = (hA[base + c] - mean) * invStd * norm2W[c] + norm2B[c];
            }
            denseTile(hC, offset, W, mlp1W, mlp1B, mlp, 0, W4, count, 'gelu');
            denseTile(mlp, 0, W4, mlp2W, mlp2B, hA, offset, W, count, 'add');
        }
    }

    // 4. output_norm(hA) -> hB, accumulate hMean, compute direction_head -> update (temporarily storing direction)
    const { outNormW, outNormB, dir0W, dir0B, dir2W, dir2B, scale0W, scale0B, scale2W, scale2B } = weights;
    hMean.fill(0);
    for (let i = 0; i < n; i++) {
        const base = i * W;
        let mean = 0;
        for (let c = 0; c < W; c++) mean += hA[base + c];
        mean /= W;
        let v = 0;
        for (let c = 0; c < W; c++) {
            const d = hA[base + c] - mean;
            v += d * d;
        }
        const invStd = 1.0 / Math.sqrt(v / W + 1e-5);
        for (let c = 0; c < W; c++) {
            const nv = (hA[base + c] - mean) * invStd * outNormW[c] + outNormB[c];
            hB[base + c] = nv;
            hMean[c] += nv;
        }

    }
    // direction_head: Linear(W->W) -> SiLU -> Linear(W->3) -> tanh
    for (let i = 0; i < n; i += 4)
        denseTile(hB, i*W, W, dir0W, dir0B, hC, i*W, W, Math.min(4,n-i), 'silu');
    for (let i = 0; i < n; i++) {
        const base = i*W;
        const o = 3 * i;
        for (let d = 0; d < 3; d++) {
            const wOff = d * W;
            let acc = dir2B[d];
            for (let c = 0; c < W; c++)
                acc += dir2W[wOff + c] * hC[base+c];
            update[o + d] = Math.tanh(acc);
        }
    }

    // 5. scale_head(hMean / n) -> controller -> logScale -> final update
    const invN = n > 0 ? 1.0 / n : 1.0;
    for (let c = 0; c < W; c++) hMean[c] *= invN;
    for (let r = 0; r < W; r++) {
        const wOff = r * W;
        let acc = scale0B[r];
        for (let c = 0; c < W; c++)
            acc += scale0W[wOff + c] * hMean[c];
        scaleHid[r] = silu(acc);
    }
    const nextLogScale = new Float32Array(3);
    const scaleExp = [0, 0, 0];
    for (let d = 0; d < 3; d++) {
        const wOff = d * W;
        let acc = scale2B[d];
        for (let c = 0; c < W; c++)
            acc += scale2W[wOff + c] * scaleHid[c];
        const ctrl = 2.0 * Math.tanh(acc * 0.5) - 1.0;
        const ls = Math.max(MIN_LOG_SCALE, history.logScale[d] + ctrl);
        nextLogScale[d] = ls;
        scaleExp[d] = Math.exp(ls);
    }
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        if (pinned[i]) {
            update[o] = 0;
            update[o + 1] = 0;
            update[o + 2] = 0;
        }
        else {
            update[o] *= scaleExp[0];
            update[o + 1] *= scaleExp[1];
            update[o + 2] *= scaleExp[2];
        }
    }

    return { update, rawGrad, nextLogScale };
}

// ---- Exact geometric queries for contact & Planar-DAT ---------------------------------------------------------------

/** Closest point on triangle (a, b, c) to point p (Ericson, Real-Time Collision Detection); writes out[0..2]=closest, out[3..5]=bary. */
export function triangleClosestPoint(ax, ay, az, bx, by, bz, cx, cy, cz, px, py, pz, out) {
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) {
        out[0] = ax; out[1] = ay; out[2] = az; out[3] = 1; out[4] = 0; out[5] = 0;
        return out;
    }
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) {
        out[0] = bx; out[1] = by; out[2] = bz; out[3] = 0; out[4] = 1; out[5] = 0;
        return out;
    }
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        out[0] = ax + v * abx; out[1] = ay + v * aby; out[2] = az + v * abz;
        out[3] = 1 - v; out[4] = v; out[5] = 0;
        return out;
    }
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) {
        out[0] = cx; out[1] = cy; out[2] = cz; out[3] = 0; out[4] = 0; out[5] = 1;
        return out;
    }
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        const w = d2 / (d2 - d6);
        out[0] = ax + w * acx; out[1] = ay + w * acy; out[2] = az + w * acz;
        out[3] = 1 - w; out[4] = 0; out[5] = w;
        return out;
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
        const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        out[0] = bx + w * (cx - bx); out[1] = by + w * (cy - by); out[2] = bz + w * (cz - bz);
        out[3] = 0; out[4] = 1 - w; out[5] = w;
        return out;
    }
    const denom = 1.0 / (va + vb + vc);
    const v = vb * denom;
    const w = vc * denom;
    out[0] = ax + abx * v + acx * w;
    out[1] = ay + aby * v + acy * w;
    out[2] = az + abz * v + acz * w;
    out[3] = 1 - v - w; out[4] = v; out[5] = w;
    return out;
}

/** Closest parameters (s, t) in [0, 1]^2 between segments [a0, a1] and [b0, b1] (Ericson). */
export function closestPointEdgeEdge(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, eps, out) {
    const d1x = a1x - a0x, d1y = a1y - a0y, d1z = a1z - a0z;
    const d2x = b1x - b0x, d2y = b1y - b0y, d2z = b1z - b0z;
    const rx = a0x - b0x, ry = a0y - b0y, rz = a0z - b0z;
    const a = d1x * d1x + d1y * d1y + d1z * d1z;
    const e = d2x * d2x + d2y * d2y + d2z * d2z;
    const f = d2x * rx + d2y * ry + d2z * rz;
    let s = 0, t = 0;
    if (a <= eps && e <= eps) {
        out[0] = 0; out[1] = 0;
        return out;
    }
    if (a <= eps) {
        s = 0;
        t = Math.max(0, Math.min(1, f / e));
    }
    else {
        const c = d1x * rx + d1y * ry + d1z * rz;
        if (e <= eps) {
            t = 0;
            s = Math.max(0, Math.min(1, -c / a));
        }
        else {
            const b = d1x * d2x + d1y * d2y + d1z * d2z;
            const denom = a * e - b * b;
            s = denom > eps * a * e ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
            t = (b * s + f) / e;
            if (t < 0) {
                t = 0;
                s = Math.max(0, Math.min(1, -c / a));
            }
            else if (t > 1) {
                t = 1;
                s = Math.max(0, Math.min(1, (b - c) / a));
            }
        }
    }
    out[0] = s;
    out[1] = t;
    return out;
}

// ---- Exact Planar-DAT separators & truncation (nedo/collision/separators.py & dat.py) -------------------------------

const _sepTmp = new Float64Array(8);
const _triTmp = new Float64Array(6);
const _eeTmp = new Float64Array(2);

function certifySeparator(rx, ry, rz, posPts, posN, negPts, negN, out) {
    const len = Math.hypot(rx, ry, rz);
    if (len <= SMALL_LEN_EPS) {
        out[0] = 0; out[1] = 0; out[2] = 0; out[3] = negPts[0]; out[4] = negPts[1]; out[5] = negPts[2]; out[6] = 0;
        return false;
    }
    const nx = rx / len, ny = ry / len, nz = rz / len;
    const ox = negPts[0], oy = negPts[1], oz = negPts[2];
    let posMin = nx * (posPts[0] - ox) + ny * (posPts[1] - oy) + nz * (posPts[2] - oz);
    for (let i = 1; i < posN; i++) {
        const p = nx * (posPts[3 * i] - ox) + ny * (posPts[3 * i + 1] - oy) + nz * (posPts[3 * i + 2] - oz);
        if (p < posMin) posMin = p;
    }
    let sx = ox, sy = oy, sz = oz, negMax = 0;
    for (let i = 1; i < negN; i++) {
        const vx = negPts[3 * i], vy = negPts[3 * i + 1], vz = negPts[3 * i + 2];
        const p = nx * (vx - ox) + ny * (vy - oy) + nz * (vz - oz);
        if (p > negMax) {
            negMax = p;
            sx = vx; sy = vy; sz = vz;
        }
    }
    const gap = posMin - negMax;
    out[0] = nx; out[1] = ny; out[2] = nz; out[3] = sx; out[4] = sy; out[5] = sz; out[6] = gap;
    return gap > 0;
}

function certifyUnoriented(rx, ry, rz, posPts, posN, negPts, negN, out) {
    if (certifySeparator(rx, ry, rz, posPts, posN, negPts, negN, out))
        return true;
    return certifySeparator(-rx, -ry, -rz, posPts, posN, negPts, negN, out);
}

function featureCross(ux, uy, uz, vx, vy, vz, out) {
    const u2 = ux * ux + uy * uy + uz * uz;
    const v2 = vx * vx + vy * vy + vz * vz;
    if (u2 <= SMALL_LEN_EPS * SMALL_LEN_EPS || v2 <= SMALL_LEN_EPS * SMALL_LEN_EPS) {
        out[0] = 0; out[1] = 0; out[2] = 0;
        return;
    }
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const c2 = cx * cx + cy * cy + cz * cz;
    if (c2 <= 1e-8 * u2 * v2) {
        out[0] = 0; out[1] = 0; out[2] = 0;
        return;
    }
    const inv = 1.0 / Math.sqrt(c2);
    out[0] = cx * inv; out[1] = cy * inv; out[2] = cz * inv;
}

function closestOnSegment(px, py, pz, ax, ay, az, bx, by, bz, out) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 <= SMALL_LEN_EPS * SMALL_LEN_EPS) {
        out[0] = ax; out[1] = ay; out[2] = az;
        return out;
    }
    const da = (px - ax) * (px - ax) + (py - ay) * (py - ay) + (pz - az) * (pz - az);
    const db = (px - bx) * (px - bx) + (py - by) * (py - by) + (pz - bz) * (pz - bz);
    if (da <= db) {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / d2));
        out[0] = ax + t * dx; out[1] = ay + t * dy; out[2] = az + t * dz;
    }
    else {
        const t = Math.max(0, Math.min(1, ((px - bx) * (-dx) + (py - by) * (-dy) + (pz - bz) * (-dz)) / d2));
        out[0] = bx - t * dx; out[1] = by - t * dy; out[2] = bz - t * dz;
    }
    return out;
}

const _pv = new Float64Array(3);
const _triPts = new Float64Array(9);
const _eaPts = new Float64Array(6);
const _ebPts = new Float64Array(6);
const _fn = new Float64Array(3);
const _cand = new Float64Array(7);
const _segPt = new Float64Array(3);

export function vtSeparator(vx, vy, vz, ax, ay, az, bx, by, bz, cx, cy, cz, eps, out) {
    _pv[0] = vx; _pv[1] = vy; _pv[2] = vz;
    _triPts[0] = ax; _triPts[1] = ay; _triPts[2] = az;
    _triPts[3] = bx; _triPts[4] = by; _triPts[5] = bz;
    _triPts[6] = cx; _triPts[7] = cy; _triPts[8] = cz;
    triangleClosestPoint(ax, ay, az, bx, by, bz, cx, cy, cz, vx, vy, vz, _triTmp);
    const valid0 = certifyUnoriented(vx - _triTmp[0], vy - _triTmp[1], vz - _triTmp[2], _pv, 1, _triPts, 3, out);
    if (valid0 && out[6] >= 2.0 * eps)
        return out[6];
    if (!valid0) {
        out[0] = 0; out[1] = 0; out[2] = 0; out[3] = ax; out[4] = ay; out[5] = az; out[6] = 0;
    }
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const e3x = cx - bx, e3y = cy - by, e3z = cz - bz;
    featureCross(e1x, e1y, e1z, e2x, e2y, e2z, _fn);
    const fnx = _fn[0], fny = _fn[1], fnz = _fn[2];
    for (let i = 0; i < 4; i++) {
        let rx, ry, rz;
        if (i === 0) { rx = fnx; ry = fny; rz = fnz; }
        else if (i === 1) { rx = fny * e1z - fnz * e1y; ry = fnz * e1x - fnx * e1z; rz = fnx * e1y - fny * e1x; }
        else if (i === 2) { rx = fny * e2z - fnz * e2y; ry = fnz * e2x - fnx * e2z; rz = fnx * e2y - fny * e2x; }
        else { rx = fny * e3z - fnz * e3y; ry = fnz * e3x - fnx * e3z; rz = fnx * e3y - fny * e3x; }
        if (certifyUnoriented(rx, ry, rz, _pv, 1, _triPts, 3, _cand) && _cand[6] > out[6]) {
            for (let k = 0; k < 7; k++) out[k] = _cand[k];
        }
    }
    return out[6];
}

export function eeSeparator(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, eps, out) {
    _eaPts[0] = a0x; _eaPts[1] = a0y; _eaPts[2] = a0z;
    _eaPts[3] = a1x; _eaPts[4] = a1y; _eaPts[5] = a1z;
    _ebPts[0] = b0x; _ebPts[1] = b0y; _ebPts[2] = b0z;
    _ebPts[3] = b1x; _ebPts[4] = b1y; _ebPts[5] = b1z;
    const dax = a1x - a0x, day = a1y - a0y, daz = a1z - a0z;
    const dbx = b1x - b0x, dby = b1y - b0y, dbz = b1z - b0z;
    closestPointEdgeEdge(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, SMALL_LEN_EPS * SMALL_LEN_EPS, _eeTmp);
    const ax0 = (a0x + _eeTmp[0] * dax) - (b0x + _eeTmp[1] * dbx);
    const ay0 = (a0y + _eeTmp[0] * day) - (b0y + _eeTmp[1] * dby);
    const az0 = (a0z + _eeTmp[0] * daz) - (b0z + _eeTmp[1] * dbz);
    const valid0 = certifyUnoriented(ax0, ay0, az0, _eaPts, 2, _ebPts, 2, out);
    if (valid0 && out[6] >= 2.0 * eps)
        return out[6];
    if (!valid0) {
        out[0] = 0; out[1] = 0; out[2] = 0; out[3] = b0x; out[4] = b0y; out[5] = b0z; out[6] = 0;
    }
    const da2 = dax * dax + day * day + daz * daz;
    const db2 = dbx * dbx + dby * dby + dbz * dbz;
    featureCross(dbx, dby, dbz, dax, day, daz, _fn);
    for (let i = 1; i <= 7; i++) {
        let rx = 0, ry = 0, rz = 0;
        if (i === 1) { rx = _fn[0]; ry = _fn[1]; rz = _fn[2]; }
        else if (i === 2) { closestOnSegment(a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, _segPt); rx = a0x - _segPt[0]; ry = a0y - _segPt[1]; rz = a0z - _segPt[2]; }
        else if (i === 3) { closestOnSegment(a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, _segPt); rx = a1x - _segPt[0]; ry = a1y - _segPt[1]; rz = a1z - _segPt[2]; }
        else if (i === 4) { closestOnSegment(b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, _segPt); rx = _segPt[0] - b0x; ry = _segPt[1] - b0y; rz = _segPt[2] - b0z; }
        else if (i === 5) { closestOnSegment(b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, _segPt); rx = _segPt[0] - b1x; ry = _segPt[1] - b1y; rz = _segPt[2] - b1z; }
        else if (i === 6 && da2 > SMALL_LEN_EPS * SMALL_LEN_EPS) {
            const p = (ax0 * dax + ay0 * day + az0 * daz) / da2;
            rx = ax0 - p * dax; ry = ay0 - p * day; rz = az0 - p * daz;
        }
        else if (i === 7 && db2 > SMALL_LEN_EPS * SMALL_LEN_EPS) {
            const p = (ax0 * dbx + ay0 * dby + az0 * dbz) / db2;
            rx = ax0 - p * dbx; ry = ay0 - p * dby; rz = az0 - p * dbz;
        }
        if (certifyUnoriented(rx, ry, rz, _eaPts, 2, _ebPts, 2, _cand) && _cand[6] > out[6]) {
            for (let k = 0; k < 7; k++) out[k] = _cand[k];
        }
    }
    return out[6];
}

export function planeTruncationT(vx, vy, vz, dvx, dvy, dvz, nx, ny, nz, dx, dy, dz, gamma, minDist = 0) {
    const s0 = nx * (vx - dx) + ny * (vy - dy) + nz * (vz - dz) - minDist;
    const s1 = s0 + nx * dvx + ny * dvy + nz * dvz;
    if (s0 < 0)
        return s1 >= s0 ? 1.0 : 0.0;
    if (s1 >= 0)
        return 1.0;
    return Math.max(0.0, Math.min(1.0, (s0 / (s0 - s1)) * gamma));
}

function divisionPlaneOffset(gap, posApproach, negApproach, eps) {
    let ratio = 0.5;
    if (gap >= 2.0 * eps) {
        const total = posApproach + negApproach;
        if (total > 0)
            ratio = negApproach / total;
        const lo = Math.max(0.05, eps / gap);
        ratio = Math.max(lo, Math.min(1.0 - lo, ratio));
    }
    return ratio * gap;
}

function pairEps(x, i0, i1, i2, i3) {
    let m = 1.0;
    const idxs = [3 * i0, 3 * i1, 3 * i2, 3 * i3];
    for (let k = 0; k < 4; k++) {
        const o = idxs[k];
        const a = Math.abs(x[o]), b = Math.abs(x[o + 1]), c = Math.abs(x[o + 2]);
        if (a > m) m = a;
        if (b > m) m = b;
        if (c > m) m = c;
    }
    return separationEps(m);
}

// ---- Spatial hash broadphase for VT / EE contact detection ----------------------------------------------------------

function cellHash(ix, iy, iz, mask) {
    return (((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) & mask);
}

/**
 * Detect candidate (vertex, face) and (edge, edge) pairs within `queryRadius`, skipping topologically excluded
 * neighbors (within `filter_rings`). Deterministic output order.
 */
export function detectSelfContactPairs(x, nVerts, faces, activeFaces, edges, activeEdges, exclRowPtr, exclVerts, queryRadius) {
    const nF = faces.length / 3;
    const nE = edges.length / 2;
    if ((!nF && !nE) || queryRadius <= 0)
        return { vtVerts: new Int32Array(0), vtFaces: new Int32Array(0), eeA: new Int32Array(0), eeB: new Int32Array(0) };

    // Estimate cell size from queryRadius + mean edge length for low hash collisions
    let cellSize = Math.max(queryRadius * 2, 1e-4);
    const invCell = 1.0 / cellSize;
    const tableSize = 1 << Math.min(16, Math.max(8, Math.ceil(Math.log2(Math.max(64, nVerts * 4)))));
    const mask = tableSize - 1;

    // 1. Hash vertices into grid for VT queries
    const head = new Int32Array(tableSize).fill(-1);
    const next = new Int32Array(nVerts);
    for (let i = 0; i < nVerts; i++) {
        const o = 3 * i;
        const h = cellHash(Math.floor(x[o] * invCell), Math.floor(x[o + 1] * invCell), Math.floor(x[o + 2] * invCell), mask);
        next[i] = head[h];
        head[h] = i;
    }

    const vtV = [];
    const vtF = [];
    const seenVert = new Int32Array(nVerts).fill(-1);
    const pad = queryRadius;
    for (let f = 0; f < nF; f++) {
        if (activeFaces && !activeFaces[f])
            continue;
        const a = faces[3 * f], b = faces[3 * f + 1], c = faces[3 * f + 2];
        const oa = 3 * a, ob = 3 * b, oc = 3 * c;
        const loX = Math.min(x[oa], x[ob], x[oc]) - pad;
        const loY = Math.min(x[oa + 1], x[ob + 1], x[oc + 1]) - pad;
        const loZ = Math.min(x[oa + 2], x[ob + 2], x[oc + 2]) - pad;
        const hiX = Math.max(x[oa], x[ob], x[oc]) + pad;
        const hiY = Math.max(x[oa + 1], x[ob + 1], x[oc + 1]) + pad;
        const hiZ = Math.max(x[oa + 2], x[ob + 2], x[oc + 2]) + pad;
        const x0 = Math.floor(loX * invCell), x1 = Math.floor(hiX * invCell);
        const y0 = Math.floor(loY * invCell), y1 = Math.floor(hiY * invCell);
        const z0 = Math.floor(loZ * invCell), z1 = Math.floor(hiZ * invCell);
        for (let cz = z0; cz <= z1; cz++)
            for (let cy = y0; cy <= y1; cy++)
                for (let cx = x0; cx <= x1; cx++) {
                    for (let v = head[cellHash(cx, cy, cz, mask)]; v !== -1; v = next[v]) {
                        if (seenVert[v] === f)
                            continue;
                        seenVert[v] = f;
                        if (v === a || v === b || v === c)
                            continue;
                        const ov = 3 * v;
                        if (x[ov] < loX || x[ov] > hiX || x[ov + 1] < loY || x[ov + 1] > hiY || x[ov + 2] < loZ || x[ov + 2] > hiZ)
                            continue;
                        if (exclRowPtr && (isExcluded(exclRowPtr, exclVerts, v, a) || isExcluded(exclRowPtr, exclVerts, v, b) || isExcluded(exclRowPtr, exclVerts, v, c)))
                            continue;
                        vtV.push(v);
                        vtF.push(f);
                    }
                }
    }

    // 2. Hash edge midpoints (with radius = half-edge + queryRadius) for EE queries
    let maxHalfEdge = 0;
    const eMid = new Float64Array(3 * nE);
    const eRad = new Float64Array(nE);
    for (let e = 0; e < nE; e++) {
        if (activeEdges && !activeEdges[e])
            continue;
        const oa = 3 * edges[2 * e], ob = 3 * edges[2 * e + 1];
        const mx = 0.5 * (x[oa] + x[ob]), my = 0.5 * (x[oa + 1] + x[ob + 1]), mz = 0.5 * (x[oa + 2] + x[ob + 2]);
        const hr = 0.5 * Math.hypot(x[ob] - x[oa], x[ob + 1] - x[oa + 1], x[ob + 2] - x[oa + 2]);
        eMid[3 * e] = mx; eMid[3 * e + 1] = my; eMid[3 * e + 2] = mz;
        eRad[e] = hr;
        if (hr > maxHalfEdge) maxHalfEdge = hr;
    }
    const eCell = Math.max(queryRadius + 2 * maxHalfEdge, 1e-4);
    const invECell = 1.0 / eCell;
    const eHead = new Int32Array(tableSize).fill(-1);
    const eNext = new Int32Array(nE);
    for (let e = 0; e < nE; e++) {
        if (activeEdges && !activeEdges[e])
            continue;
        const o = 3 * e;
        const h = cellHash(Math.floor(eMid[o] * invECell), Math.floor(eMid[o + 1] * invECell), Math.floor(eMid[o + 2] * invECell), mask);
        eNext[e] = eHead[h];
        eHead[h] = e;
    }

    const eeA = [];
    const eeB = [];
    const seenEdge = new Int32Array(nE).fill(-1);
    for (let ea = 0; ea < nE; ea++) {
        if (activeEdges && !activeEdges[ea])
            continue;
        const a0 = edges[2 * ea], a1 = edges[2 * ea + 1];
        const o = 3 * ea;
        const mx = eMid[o], my = eMid[o + 1], mz = eMid[o + 2], ra = eRad[ea];
        const cx = Math.floor(mx * invECell), cy = Math.floor(my * invECell), cz = Math.floor(mz * invECell);
        for (let dz = -1; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    for (let eb = eHead[cellHash(cx + dx, cy + dy, cz + dz, mask)]; eb !== -1; eb = eNext[eb]) {
                        if (eb <= ea || seenEdge[eb] === ea)
                            continue;
                        seenEdge[eb] = ea;
                        const b0 = edges[2 * eb], b1 = edges[2 * eb + 1];
                        if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1)
                            continue;
                        const rLim = ra + eRad[eb] + queryRadius;
                        const dmx = mx - eMid[3 * eb], dmy = my - eMid[3 * eb + 1], dmz = mz - eMid[3 * eb + 2];
                        if (dmx * dmx + dmy * dmy + dmz * dmz > rLim * rLim)
                            continue;
                        if (exclRowPtr && (
                            isExcluded(exclRowPtr, exclVerts, a0, b0) || isExcluded(exclRowPtr, exclVerts, a0, b1) ||
                            isExcluded(exclRowPtr, exclVerts, a1, b0) || isExcluded(exclRowPtr, exclVerts, a1, b1)
                        ))
                            continue;
                        eeA.push(ea);
                        eeB.push(eb);
                    }
                }
    }

    return {
        vtVerts: Int32Array.from(vtV),
        vtFaces: Int32Array.from(vtF),
        eeA: Int32Array.from(eeA),
        eeB: Int32Array.from(eeB),
    };
}

/**
 * Planar-DAT projection (exact port of `nedo/collision/dat.py`): guarantees penetration-free updates
 * across all VT and EE pairs in `snapshot`, plus sphere motion budget relative to `snapshot.reference`.
 */
export function projectDAT(snapshot, proposed, current, faces, edges, queryRadius, gamma, outPositions, scratch = null) {
    const n = current.length / 3;
    const sc = scratch ?? getOptimizerScratch(null, n, 96);
    const { disp, fractions, vertLo, vertHi } = sc;
    const pairs = snapshot.contacts;
    const vtN = pairs.vtVerts.length;
    const eeN = pairs.eeA.length;

    // 1. Init displacements, expanded vertex AABBs, fractions = 1.0
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        const px = current[o], py = current[o + 1], pz = current[o + 2];
        const dx = proposed[o] - px, dy = proposed[o + 1] - py, dz = proposed[o + 2] - pz;
        disp[o] = dx; disp[o + 1] = dy; disp[o + 2] = dz;
        const motion = Math.hypot(dx, dy, dz);
        const scale = Math.max(1.0, Math.abs(px), Math.abs(py), Math.abs(pz));
        const pad = (motion + 24.0 * separationEps(scale)) * DAT_MARGIN_SCALE + 1e-5 * scale;
        vertLo[o] = px - pad; vertLo[o + 1] = py - pad; vertLo[o + 2] = pz - pad;
        vertHi[o] = px + pad; vertHi[o + 1] = py + pad; vertHi[o + 2] = pz + pad;
        fractions[i] = 1.0;
    }

    // 2. Build primitive AABBs & truncate VT / EE pairs
    if (vtN > 0) {
        const nF = faces.length / 3;
        if (!sc.faceLo || sc.faceLo.length < 3 * nF) {
            sc.faceLo = new Float64Array(3 * nF);
            sc.faceHi = new Float64Array(3 * nF);
        }
        const fLo = sc.faceLo, fHi = sc.faceHi;
        for (let f = 0; f < nF; f++) {
            const oa = 3 * faces[3 * f], ob = 3 * faces[3 * f + 1], oc = 3 * faces[3 * f + 2];
            const loX = Math.min(current[oa], current[ob], current[oc]);
            const loY = Math.min(current[oa + 1], current[ob + 1], current[oc + 1]);
            const loZ = Math.min(current[oa + 2], current[ob + 2], current[oc + 2]);
            const hiX = Math.max(current[oa], current[ob], current[oc]);
            const hiY = Math.max(current[oa + 1], current[ob + 1], current[oc + 1]);
            const hiZ = Math.max(current[oa + 2], current[ob + 2], current[oc + 2]);
            const m2 = Math.max(
                disp[oa] * disp[oa] + disp[oa + 1] * disp[oa + 1] + disp[oa + 2] * disp[oa + 2],
                disp[ob] * disp[ob] + disp[ob + 1] * disp[ob + 1] + disp[ob + 2] * disp[ob + 2],
                disp[oc] * disp[oc] + disp[oc + 1] * disp[oc + 1] + disp[oc + 2] * disp[oc + 2],
            );
            const scale = Math.max(1.0, Math.abs(loX), Math.abs(loY), Math.abs(loZ), Math.abs(hiX), Math.abs(hiY), Math.abs(hiZ));
            const extent = Math.max(hiX - loX, hiY - loY, hiZ - loZ);
            const pad = (Math.sqrt(m2) + 24.0 * separationEps(scale) + 0.01 * extent) * DAT_MARGIN_SCALE + 1e-5 * scale;
            const o = 3 * f;
            fLo[o] = loX - pad; fLo[o + 1] = loY - pad; fLo[o + 2] = loZ - pad;
            fHi[o] = hiX + pad; fHi[o + 1] = hiY + pad; fHi[o + 2] = hiZ + pad;
        }
        for (let p = 0; p < vtN; p++) {
            const v = pairs.vtVerts[p], f = pairs.vtFaces[p];
            const ov = 3 * v, of = 3 * f;
            if (vertHi[ov] < fLo[of] || fHi[of] < vertLo[ov] ||
                vertHi[ov + 1] < fLo[of + 1] || fHi[of + 1] < vertLo[ov + 1] ||
                vertHi[ov + 2] < fLo[of + 2] || fHi[of + 2] < vertLo[ov + 2])
                continue;
            const t0 = faces[of], t1 = faces[of + 1], t2 = faces[of + 2];
            const o0 = 3 * t0, o1 = 3 * t1, o2 = 3 * t2;
            const dvn = disp[ov] * disp[ov] + disp[ov + 1] * disp[ov + 1] + disp[ov + 2] * disp[ov + 2];
            const d0n = disp[o0] * disp[o0] + disp[o0 + 1] * disp[o0 + 1] + disp[o0 + 2] * disp[o0 + 2];
            const d1n = disp[o1] * disp[o1] + disp[o1 + 1] * disp[o1 + 1] + disp[o1 + 2] * disp[o1 + 2];
            const d2n = disp[o2] * disp[o2] + disp[o2 + 1] * disp[o2 + 1] + disp[o2 + 2] * disp[o2 + 2];
            if (dvn === 0 && d0n === 0 && d1n === 0 && d2n === 0)
                continue;
            const eps = pairEps(current, v, t0, t1, t2);
            const gap = vtSeparator(
                current[ov], current[ov + 1], current[ov + 2],
                current[o0], current[o0 + 1], current[o0 + 2],
                current[o1], current[o1 + 1], current[o1 + 2],
                current[o2], current[o2 + 1], current[o2 + 2],
                eps, _sepTmp,
            );
            if (gap <= 0)
                continue;
            const nx = _sepTmp[0], ny = _sepTmp[1], nz = _sepTmp[2];
            const vApp = Math.max(-(nx * disp[ov] + ny * disp[ov + 1] + nz * disp[ov + 2]), 0);
            const tApp = Math.max(
                nx * disp[o0] + ny * disp[o0 + 1] + nz * disp[o0 + 2],
                nx * disp[o1] + ny * disp[o1 + 1] + nz * disp[o1 + 2],
                nx * disp[o2] + ny * disp[o2 + 1] + nz * disp[o2 + 2],
                0,
            );
            const off = divisionPlaneOffset(gap, vApp, tApp, eps);
            const px = _sepTmp[3] + off * nx, py = _sepTmp[4] + off * ny, pz = _sepTmp[5] + off * nz;
            const tv = planeTruncationT(current[ov], current[ov + 1], current[ov + 2], disp[ov], disp[ov + 1], disp[ov + 2], nx, ny, nz, px, py, pz, gamma, eps);
            if (tv < fractions[v]) fractions[v] = tv;
            const tt0 = planeTruncationT(current[o0], current[o0 + 1], current[o0 + 2], disp[o0], disp[o0 + 1], disp[o0 + 2], -nx, -ny, -nz, px, py, pz, gamma, eps);
            if (tt0 < fractions[t0]) fractions[t0] = tt0;
            const tt1 = planeTruncationT(current[o1], current[o1 + 1], current[o1 + 2], disp[o1], disp[o1 + 1], disp[o1 + 2], -nx, -ny, -nz, px, py, pz, gamma, eps);
            if (tt1 < fractions[t1]) fractions[t1] = tt1;
            const tt2 = planeTruncationT(current[o2], current[o2 + 1], current[o2 + 2], disp[o2], disp[o2 + 1], disp[o2 + 2], -nx, -ny, -nz, px, py, pz, gamma, eps);
            if (tt2 < fractions[t2]) fractions[t2] = tt2;
        }
    }

    if (eeN > 0) {
        const nE = edges.length / 2;
        if (!sc.edgeLo || sc.edgeLo.length < 3 * nE) {
            sc.edgeLo = new Float64Array(3 * nE);
            sc.edgeHi = new Float64Array(3 * nE);
        }
        const eLo = sc.edgeLo, eHi = sc.edgeHi;
        for (let e = 0; e < nE; e++) {
            const oa = 3 * edges[2 * e], ob = 3 * edges[2 * e + 1];
            const loX = Math.min(current[oa], current[ob]), loY = Math.min(current[oa + 1], current[ob + 1]), loZ = Math.min(current[oa + 2], current[ob + 2]);
            const hiX = Math.max(current[oa], current[ob]), hiY = Math.max(current[oa + 1], current[ob + 1]), hiZ = Math.max(current[oa + 2], current[ob + 2]);
            const m2 = Math.max(
                disp[oa] * disp[oa] + disp[oa + 1] * disp[oa + 1] + disp[oa + 2] * disp[oa + 2],
                disp[ob] * disp[ob] + disp[ob + 1] * disp[ob + 1] + disp[ob + 2] * disp[ob + 2],
            );
            const scale = Math.max(1.0, Math.abs(loX), Math.abs(loY), Math.abs(loZ), Math.abs(hiX), Math.abs(hiY), Math.abs(hiZ));
            const extent = Math.max(hiX - loX, hiY - loY, hiZ - loZ);
            const pad = (Math.sqrt(m2) + 24.0 * separationEps(scale) + 0.01 * extent) * DAT_MARGIN_SCALE + 1e-5 * scale;
            const o = 3 * e;
            eLo[o] = loX - pad; eLo[o + 1] = loY - pad; eLo[o + 2] = loZ - pad;
            eHi[o] = hiX + pad; eHi[o + 1] = hiY + pad; eHi[o + 2] = hiZ + pad;
        }
        for (let p = 0; p < eeN; p++) {
            const ea = pairs.eeA[p], eb = pairs.eeB[p];
            const oea = 3 * ea, oeb = 3 * eb;
            if (eHi[oea] < eLo[oeb] || eHi[oeb] < eLo[oea] ||
                eHi[oea + 1] < eLo[oeb + 1] || eHi[oeb + 1] < eLo[oea + 1] ||
                eHi[oea + 2] < eLo[oeb + 2] || eHi[oeb + 2] < eLo[oea + 2])
                continue;
            const a0 = edges[2 * ea], a1 = edges[2 * ea + 1], b0 = edges[2 * eb], b1 = edges[2 * eb + 1];
            const oa0 = 3 * a0, oa1 = 3 * a1, ob0 = 3 * b0, ob1 = 3 * b1;
            if ((disp[oa0] === 0 && disp[oa0 + 1] === 0 && disp[oa0 + 2] === 0) &&
                (disp[oa1] === 0 && disp[oa1 + 1] === 0 && disp[oa1 + 2] === 0) &&
                (disp[ob0] === 0 && disp[ob0 + 1] === 0 && disp[ob0 + 2] === 0) &&
                (disp[ob1] === 0 && disp[ob1 + 1] === 0 && disp[ob1 + 2] === 0))
                continue;
            const eps = pairEps(current, a0, a1, b0, b1);
            const gap = eeSeparator(
                current[oa0], current[oa0 + 1], current[oa0 + 2],
                current[oa1], current[oa1 + 1], current[oa1 + 2],
                current[ob0], current[ob0 + 1], current[ob0 + 2],
                current[ob1], current[ob1 + 1], current[ob1 + 2],
                eps, _sepTmp,
            );
            if (gap <= 0)
                continue;
            const nx = _sepTmp[0], ny = _sepTmp[1], nz = _sepTmp[2];
            const aApp = Math.max(-(nx * disp[oa0] + ny * disp[oa0 + 1] + nz * disp[oa0 + 2]), -(nx * disp[oa1] + ny * disp[oa1 + 1] + nz * disp[oa1 + 2]), 0);
            const bApp = Math.max(nx * disp[ob0] + ny * disp[ob0 + 1] + nz * disp[ob0 + 2], nx * disp[ob1] + ny * disp[ob1 + 1] + nz * disp[ob1 + 2], 0);
            const off = divisionPlaneOffset(gap, aApp, bApp, eps);
            const px = _sepTmp[3] + off * nx, py = _sepTmp[4] + off * ny, pz = _sepTmp[5] + off * nz;
            const ta0 = planeTruncationT(current[oa0], current[oa0 + 1], current[oa0 + 2], disp[oa0], disp[oa0 + 1], disp[oa0 + 2], nx, ny, nz, px, py, pz, gamma, eps);
            if (ta0 < fractions[a0]) fractions[a0] = ta0;
            const ta1 = planeTruncationT(current[oa1], current[oa1 + 1], current[oa1 + 2], disp[oa1], disp[oa1 + 1], disp[oa1 + 2], nx, ny, nz, px, py, pz, gamma, eps);
            if (ta1 < fractions[a1]) fractions[a1] = ta1;
            const tb0 = planeTruncationT(current[ob0], current[ob0 + 1], current[ob0 + 2], disp[ob0], disp[ob0 + 1], disp[ob0 + 2], -nx, -ny, -nz, px, py, pz, gamma, eps);
            if (tb0 < fractions[b0]) fractions[b0] = tb0;
            const tb1 = planeTruncationT(current[ob1], current[ob1 + 1], current[ob1 + 2], disp[ob1], disp[ob1 + 1], disp[ob1 + 2], -nx, -ny, -nz, px, py, pz, gamma, eps);
            if (tb1 < fractions[b1]) fractions[b1] = tb1;
        }
    }

    // 3. Apply truncation + sphere motion budget (`radius = gamma * queryRadius * 0.5`)
    const radius = gamma * queryRadius * 0.5;
    const refreshRadius = radius * (1.0 - 1e-6);
    const ref = snapshot.reference;
    let needsRefresh = false;
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        const frac = fractions[i];
        const dirx = disp[o] * frac, diry = disp[o + 1] * frac, dirz = disp[o + 2] * frac;
        const ox = current[o] - ref[o], oy = current[o + 1] - ref[o + 1], oz = current[o + 2] - ref[o + 2];
        const a = dirx * dirx + diry * diry + dirz * dirz;
        let budget = 1.0;
        const endLen = Math.hypot(ox + dirx, oy + diry, oz + dirz);
        if (endLen > radius && a > 0) {
            const b = 2.0 * (ox * dirx + oy * diry + oz * dirz);
            const c = (ox * ox + oy * oy + oz * oz) - radius * radius;
            const disc = Math.sqrt(Math.max(b * b - 4.0 * a * c, 0));
            const root = b >= 0
                ? (-2.0 * c) / Math.max(b + disc, 1e-30)
                : (-b + disc) / Math.max(2.0 * a, 1e-30);
            budget = Math.max(0.0, Math.min(1.0, root));
        }
        const nx = current[o] + dirx * budget;
        const ny = current[o + 1] + diry * budget;
        const nz = current[o + 2] + dirz * budget;
        outPositions[o] = nx;
        outPositions[o + 1] = ny;
        outPositions[o + 2] = nz;
        if (budget < 1.0 || Math.hypot(nx - ref[o], ny - ref[o + 1], nz - ref[o + 2]) >= refreshRadius)
            needsRefresh = true;
    }
    return needsRefresh;
}

// ---- Exact Analytical SI Energies & Gradients -----------------------------------------------------------------------

function contactPotential(distance, radius, stiffness, out) {
    const pen = radius - distance;
    if (pen <= 0) {
        out[0] = 0; out[1] = 0;
        return;
    }
    const load = stiffness * (pen / radius) * pen;
    out[0] = load * pen / 3.0;
    out[1] = load;
}

function frictionWork(rx, ry, rz, nx, ny, nz, load, eps, out) {
    const rn = rx * nx + ry * ny + rz * nz;
    const tx = rx - rn * nx, ty = ry - rn * ny, tz = rz - rn * nz;
    const dist = Math.hypot(tx, ty, tz);
    if (load <= 0 || dist <= 0) {
        out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0;
        return;
    }
    const ratio = Math.min(dist / eps, 1.0);
    let val, deriv;
    if (dist < eps) {
        val = load * dist * ratio * (1.0 - ratio / 3.0);
        deriv = load * ratio * (2.0 - ratio);
    }
    else {
        val = load * (dist - eps / 3.0);
        deriv = load;
    }
    const invD = deriv / dist;
    let gx = tx * invD, gy = ty * invD, gz = tz * invD;
    const gn = gx * nx + gy * ny + gz * nz;
    out[0] = val;
    out[1] = gx - gn * nx;
    out[2] = gy - gn * ny;
    out[3] = gz - gn * nz;
}

const _cpOut = new Float64Array(2);
const _fwOut = new Float64Array(4);
const _sdOut = new Float64Array(4);
const _bodyTmp = new Float64Array(6);
const _lTmp = [0, 0, 0];
const _nTmp = [0, 0, 0];

/** Signed distance query against one rigid body: returns true if within `radius`, writing out=[gap, nx, ny, nz]. */
function bodySignedDistance(body, px, py, pz, radius, pushOutOfBody, out) {
    const { shape, p, q } = body;
    const t = shape.type;
    if (t === 'mesh' || t === 'hull' || t === 'hulls') {
        const tri = triangleCollider(shape);
        if (tri && tri.I.length) {
            const iq = [-q[0], -q[1], -q[2], q[3]];
            rotateVec(iq, px - p[0], py - p[1], pz - p[2], _lTmp);
            // Quick AABB check with radius margin
            const bx = body.box ?? null;
            if (bx) {
                const c = bx.centre, h = bx.half;
                if (Math.abs(_lTmp[0] - c[0]) > h[0] + radius || Math.abs(_lTmp[1] - c[1]) > h[1] + radius || Math.abs(_lTmp[2] - c[2]) > h[2] + radius)
                    return false;
            }
            const V = tri.V, I = tri.I;
            let bestD2 = radius * radius, bestCx = 0, bestCy = 0, bestCz = 0, bestF = -1;
            for (let f = 0; f < I.length; f += 3) {
                const ia = 3 * I[f], ib = 3 * I[f + 1], ic = 3 * I[f + 2];
                triangleClosestPoint(V[ia], V[ia + 1], V[ia + 2], V[ib], V[ib + 1], V[ib + 2], V[ic], V[ic + 1], V[ic + 2], _lTmp[0], _lTmp[1], _lTmp[2], _triTmp);
                const dx = _lTmp[0] - _triTmp[0], dy = _lTmp[1] - _triTmp[1], dz = _lTmp[2] - _triTmp[2];
                const d2 = dx * dx + dy * dy + dz * dz;
                if (d2 < bestD2) {
                    bestD2 = d2;
                    bestCx = _triTmp[0]; bestCy = _triTmp[1]; bestCz = _triTmp[2];
                    bestF = f;
                }
            }
            if (bestF < 0)
                return false;
            const ia = 3 * I[bestF], ib = 3 * I[bestF + 1], ic = 3 * I[bestF + 2];
            const e1x = V[ib] - V[ia], e1y = V[ib + 1] - V[ia + 1], e1z = V[ib + 2] - V[ia + 2];
            const e2x = V[ic] - V[ia], e2y = V[ic + 1] - V[ia + 1], e2z = V[ic + 2] - V[ia + 2];
            let fnx = e1y * e2z - e1z * e2y, fny = e1z * e2x - e1x * e2z, fnz = e1x * e2y - e1y * e2x;
            const fl = Math.hypot(fnx, fny, fnz) || 1;
            fnx /= fl; fny /= fl; fnz /= fl;
            const vx = _lTmp[0] - bestCx, vy = _lTmp[1] - bestCy, vz = _lTmp[2] - bestCz;
            const d = Math.sqrt(bestD2);
            const sign = (vx * fnx + vy * fny + vz * fnz) >= 0 ? 1 : -1;
            let lnx = d > 1e-12 ? (sign * vx / d) : fnx;
            let lny = d > 1e-12 ? (sign * vy / d) : fny;
            let lnz = d > 1e-12 ? (sign * vz / d) : fnz;
            rotateVec(q, lnx, lny, lnz, _nTmp);
            out[0] = sign * d;
            out[1] = _nTmp[0]; out[2] = _nTmp[1]; out[3] = _nTmp[2];
            return out[0] < radius;
        }
    }
    // Analytic shapes (sphere, box, capsule, cylinder, fallback box) via CommandAGI's exact pushOutOfBody
    if (!pushOutOfBody(body, px, py, pz, radius, _bodyTmp))
        return false;
    const nx = _bodyTmp[3], ny = _bodyTmp[4], nz = _bodyTmp[5];
    const pushDepth = (_bodyTmp[0] - px) * nx + (_bodyTmp[1] - py) * ny + (_bodyTmp[2] - pz) * nz;
    out[0] = radius - pushDepth;
    out[1] = nx; out[2] = ny; out[3] = nz;
    return true;
}

/**
 * Evaluate NeDO's total incremental potential energy and/or per-vertex gradient (SI units).
 * Supports cloth stretching, dihedral bending, volumetric Stable Neo-Hookean tets, stitching,
 * ground/bounds/rigid-body contact + friction, and self/multi-layer VT + EE contact + friction.
 */
export function evaluateNedoObjective(nedo, x, inertial, prevX, dt, env, pushOutOfBody, gradOut, recordContacts = null) {
    const { n, mode, config, mass } = nedo;
    const g = env.gravity ?? [0, 0, -STANDARD_GRAVITY];
    const invDt2 = 1.0 / (dt * dt);
    const computeGrad = gradOut !== null;
    if (computeGrad)
        gradOut.fill(0);

    let eInertia = 0, eGravity = 0, eStretch = 0, eBend = 0, eTet = 0, eStitch = 0, eBodyC = 0, eBodyF = 0, eSelfC = 0, eSelfF = 0;

    // 1. Vertex inertia + gravity + external loads + ground + bounds + rigid bodies
    const load = nedo.load;
    const bodies = env.bodies ?? [];
    const ground = nedo.ground !== false;
    const bounds = nedo.bounds ?? null;
    const bRad = config.body_contact_radius;
    const bK = config.body_contact_stiffness;
    const muBody = nedo.friction ?? 0.4;
    const fEps = Math.max(1e-6, config.friction_eps * dt);

    if (recordContacts) {
        recordContacts.contactF.fill(0);
        recordContacts.contactN.fill(0);
        recordContacts.contactTouch.fill(-2);
        if (recordContacts.J)
            recordContacts.J.fill(0);
    }

    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        const mi = mass[i];
        const xi = x[o], yi = x[o + 1], zi = x[o + 2];
        const dx = xi - inertial[o], dy = yi - inertial[o + 1], dz = zi - inertial[o + 2];
        eInertia += 0.5 * mi * (dx * dx + dy * dy + dz * dz) * invDt2;
        const lx = load ? load[o] : 0, ly = load ? load[o + 1] : 0, lz = load ? load[o + 2] : 0;
        eGravity -= mi * (g[0] * xi + g[1] * yi + g[2] * zi) + (lx * xi + ly * yi + lz * zi);
        if (computeGrad) {
            gradOut[o] += mi * dx * invDt2 - mi * g[0] - lx;
            gradOut[o + 1] += mi * dy * invDt2 - mi * g[1] - ly;
            gradOut[o + 2] += mi * dz * invDt2 - mi * g[2] - lz;
        }

        // Ground plane z = 0 (normal = +z)
        if (ground && zi < bRad) {
            contactPotential(zi, bRad, bK, _cpOut);
            const cVal = _cpOut[0], cLoad = _cpOut[1];
            if (cLoad > 0) {
                eBodyC += cVal;
                frictionWork(xi - prevX[o], yi - prevX[o + 1], zi - prevX[o + 2], 0, 0, 1, muBody * cLoad, fEps, _fwOut);
                eBodyF += _fwOut[0];
                if (computeGrad) {
                    gradOut[o] += _fwOut[1];
                    gradOut[o + 1] += _fwOut[2];
                    gradOut[o + 2] += -cLoad + _fwOut[3];
                }
                if (recordContacts) {
                    recordContacts.contactF[o] -= _fwOut[1];
                    recordContacts.contactF[o + 1] -= _fwOut[2];
                    recordContacts.contactF[o + 2] += cLoad - _fwOut[3];
                    recordContacts.contactN[o] = 0; recordContacts.contactN[o + 1] = 0; recordContacts.contactN[o + 2] = 1;
                    recordContacts.contactTouch[i] = -1;
                }
            }
        }

        // Bounding walls
        if (bounds) {
            const [lo, hi] = bounds;
            for (let d = 0; d < 3; d++) {
                const posD = x[o + d];
                if (posD - lo[d] < bRad) {
                    contactPotential(posD - lo[d], bRad, bK, _cpOut);
                    if (_cpOut[1] > 0) {
                        eBodyC += _cpOut[0];
                        if (computeGrad) gradOut[o + d] -= _cpOut[1];
                        if (recordContacts) {
                            recordContacts.contactF[o + d] += _cpOut[1];
                            recordContacts.contactN[o + d] = 1;
                            recordContacts.contactTouch[i] = -1;
                        }
                    }
                }
                if (hi[d] - posD < bRad) {
                    contactPotential(hi[d] - posD, bRad, bK, _cpOut);
                    if (_cpOut[1] > 0) {
                        eBodyC += _cpOut[0];
                        if (computeGrad) gradOut[o + d] += _cpOut[1];
                        if (recordContacts) {
                            recordContacts.contactF[o + d] -= _cpOut[1];
                            recordContacts.contactN[o + d] = -1;
                            recordContacts.contactTouch[i] = -1;
                        }
                    }
                }
            }
        }

        // Rigid bodies
        for (let bi = 0; bi < bodies.length; bi++) {
            const b = bodies[bi];
            if (!bodySignedDistance(b, xi, yi, zi, bRad, pushOutOfBody, _sdOut))
                continue;
            const gap = _sdOut[0], nx = _sdOut[1], ny = _sdOut[2], nz = _sdOut[3];
            contactPotential(gap, bRad, bK, _cpOut);
            const cVal = _cpOut[0], cLoad = _cpOut[1];
            if (cLoad <= 0)
                continue;
            eBodyC += cVal;
            // Body point velocity displacement over dt
            let bdx = 0, bdy = 0, bdz = 0;
            if (b.v) {
                const rx = xi - b.p[0], ry = yi - b.p[1], rz = zi - b.p[2];
                const wx = b.w ? b.w[0] : 0, wy = b.w ? b.w[1] : 0, wz = b.w ? b.w[2] : 0;
                bdx = (b.v[0] + wy * rz - wz * ry) * dt;
                bdy = (b.v[1] + wz * rx - wx * rz) * dt;
                bdz = (b.v[2] + wx * ry - wy * rx) * dt;
            }
            frictionWork(xi - prevX[o] - bdx, yi - prevX[o + 1] - bdy, zi - prevX[o + 2] - bdz, nx, ny, nz, muBody * cLoad, fEps, _fwOut);
            eBodyF += _fwOut[0];
            const gx = -cLoad * nx + _fwOut[1];
            const gy = -cLoad * ny + _fwOut[2];
            const gz = -cLoad * nz + _fwOut[3];
            if (computeGrad) {
                gradOut[o] += gx;
                gradOut[o + 1] += gy;
                gradOut[o + 2] += gz;
            }
            if (recordContacts) {
                // Force on vertex is -grad; reaction impulse on body is +grad * dt
                recordContacts.contactF[o] -= gx;
                recordContacts.contactF[o + 1] -= gy;
                recordContacts.contactF[o + 2] -= gz;
                recordContacts.contactN[o] = nx; recordContacts.contactN[o + 1] = ny; recordContacts.contactN[o + 2] = nz;
                recordContacts.contactTouch[i] = bi;
                if (recordContacts.J) {
                    const jx = gx * dt, jy = gy * dt, jz = gz * dt;
                    const cx = xi - nx * bRad - b.p[0], cy = yi - ny * bRad - b.p[1], cz = zi - nz * bRad - b.p[2];
                    const q = 7 * bi;
                    recordContacts.J[q] += jx;
                    recordContacts.J[q + 1] += jy;
                    recordContacts.J[q + 2] += jz;
                    recordContacts.J[q + 3] += cy * jz - cz * jy;
                    recordContacts.J[q + 4] += cz * jx - cx * jz;
                    recordContacts.J[q + 5] += cx * jy - cy * jx;
                    recordContacts.J[q + 6] += cLoad * dt;
                }
            }
        }
    }

    // 2. Cloth membrane stretching & dihedral hinge bending (exact `nedo/energy/kernels.py`)
    if (mode === 'cloth') {
        const { faces, activeFaces, dmInv, area, mu, bulk, slope } = nedo;
        const nF = area.length;
        for (let f = 0; f < nF; f++) {
            if (activeFaces && !activeFaces[f])
                continue;
            const af = area[f];
            if (af <= 0)
                continue;
            const oi = 3 * faces[3 * f], oj = 3 * faces[3 * f + 1], ok = 3 * faces[3 * f + 2];
            const ax = x[oj] - x[oi], ay = x[oj + 1] - x[oi + 1], az = x[oj + 2] - x[oi + 2];
            const bx = x[ok] - x[oi], by = x[ok + 1] - x[oi + 1], bz = x[ok + 2] - x[oi + 2];
            const dm00 = dmInv[4 * f], dm10 = dmInv[4 * f + 1], dm01 = dmInv[4 * f + 2], dm11 = dmInv[4 * f + 3];
            const f0x = ax * dm00 + bx * dm10, f0y = ay * dm00 + by * dm10, f0z = az * dm00 + bz * dm10;
            const f1x = ax * dm01 + bx * dm11, f1y = ay * dm01 + by * dm11, f1z = az * dm01 + bz * dm11;
            const crx = f0y * f1z - f0z * f1y, cry = f0z * f1x - f0x * f1z, crz = f0x * f1y - f0y * f1x;
            const det = crx * crx + cry * cry + crz * crz;
            const ratio = Math.sqrt(det > 1e-20 ? det : 1e-20);
            const inv1 = f0x * f0x + f0y * f0y + f0z * f0z + f1x * f1x + f1y * f1y + f1z * f1z;
            let density = 0.5 * mu * (inv1 - 2.0 * ratio) + 0.5 * bulk * (ratio - 1.0) * (ratio - 1.0);
            if (det < 1e-20)
                density += slope * (det - 1e-20);
            eStretch += af * density;
            if (computeGrad) {
                const deriv = det < 1e-20 ? slope : (bulk * (ratio - 1.0) - mu) / (2.0 * ratio);
                const c0x = f1y * crz - f1z * cry, c0y = f1z * crx - f1x * crz, c0z = f1x * cry - f1y * crx;
                const c1x = cry * f0z - crz * f0y, c1y = crz * f0x - crx * f0z, c1z = crx * f0y - cry * f0x;
                const p0x = af * (mu * f0x + 2.0 * deriv * c0x);
                const p0y = af * (mu * f0y + 2.0 * deriv * c0y);
                const p0z = af * (mu * f0z + 2.0 * deriv * c0z);
                const p1x = af * (mu * f1x + 2.0 * deriv * c1x);
                const p1y = af * (mu * f1y + 2.0 * deriv * c1y);
                const p1z = af * (mu * f1z + 2.0 * deriv * c1z);
                const g1x = p0x * dm00 + p1x * dm01, g1y = p0y * dm00 + p1y * dm01, g1z = p0z * dm00 + p1z * dm01;
                const g2x = p0x * dm10 + p1x * dm11, g2y = p0y * dm10 + p1y * dm11, g2z = p0z * dm10 + p1z * dm11;
                gradOut[oi] -= g1x + g2x; gradOut[oi + 1] -= g1y + g2y; gradOut[oi + 2] -= g1z + g2z;
                gradOut[oj] += g1x; gradOut[oj + 1] += g1y; gradOut[oj + 2] += g1z;
                gradOut[ok] += g2x; gradOut[ok + 1] += g2y; gradOut[ok + 2] += g2z;
            }
        }

        const { hinges, activeHinges, hingeWeight, hingeRest } = nedo;
        const nH = hingeWeight.length;
        for (let h = 0; h < nH; h++) {
            if (activeHinges && !activeHinges[h])
                continue;
            const wt = hingeWeight[h];
            if (wt <= 0)
                continue;
            const o0 = 3 * hinges[4 * h], o1 = 3 * hinges[4 * h + 1], o2 = 3 * hinges[4 * h + 2], o3 = 3 * hinges[4 * h + 3];
            const ax = x[o2] - x[o0], ay = x[o2 + 1] - x[o0 + 1], az = x[o2 + 2] - x[o0 + 2];
            const bx = x[o3] - x[o0], by = x[o3 + 1] - x[o0 + 1], bz = x[o3 + 2] - x[o0 + 2];
            const cx = x[o3] - x[o1], cy = x[o3 + 1] - x[o1 + 1], cz = x[o3 + 2] - x[o1 + 2];
            const dx = x[o2] - x[o1], dy = x[o2 + 1] - x[o1 + 1], dz = x[o2 + 2] - x[o1 + 2];
            const f1x = ay * bz - az * by, f1y = az * bx - ax * bz, f1z = ax * by - ay * bx;
            const f2x = cy * dz - cz * dy, f2y = cz * dx - cx * dz, f2z = cx * dy - cy * dx;
            const ex = x[o3] - x[o2], ey = x[o3 + 1] - x[o2 + 1], ez = x[o3 + 2] - x[o2 + 2];
            const al = Math.hypot(f1x, f1y, f1z), bl = Math.hypot(f2x, f2y, f2z), el = Math.hypot(ex, ey, ez);
            if (al < 1e-6 || bl < 1e-6 || el < 1e-6)
                continue;
            const n1x = f1x / al, n1y = f1y / al, n1z = f1z / al;
            const n2x = f2x / bl, n2y = f2y / bl, n2z = f2z / bl;
            const tx = ex / el, ty = ey / el, tz = ez / el;
            const crx = n1y * n2z - n1z * n2y, cry = n1z * n2x - n1x * n2z, crz = n1x * n2y - n1y * n2x;
            const cosine = n1x * n2x + n1y * n2y + n1z * n2z;
            const sine = tx * crx + ty * cry + tz * crz;
            let angle = Math.atan2(sine, cosine) - hingeRest[h];
            if (angle > Math.PI) angle -= 2 * Math.PI;
            else if (angle < -Math.PI) angle += 2 * Math.PI;
            eBend += 0.5 * wt * angle * angle;
            if (computeGrad) {
                const scale = wt * angle / (cosine * cosine + sine * sine);
                const dc = -sine * scale, ds = cosine * scale;
                // g1 = normal_derivative(n1, al, dc*n2 + ds*(n2 x t))
                const u1x = dc * n2x + ds * (n2y * tz - n2z * ty);
                const u1y = dc * n2y + ds * (n2z * tx - n2x * tz);
                const u1z = dc * n2z + ds * (n2x * ty - n2y * tx);
                const d1 = n1x * u1x + n1y * u1y + n1z * u1z;
                const g1x = (u1x - n1x * d1) / al, g1y = (u1y - n1y * d1) / al, g1z = (u1z - n1z * d1) / al;
                // g2 = normal_derivative(n2, bl, dc*n1 + ds*(t x n1))
                const u2x = dc * n1x + ds * (ty * n1z - tz * n1y);
                const u2y = dc * n1y + ds * (tz * n1x - tx * n1z);
                const u2z = dc * n1z + ds * (tx * n1y - ty * n1x);
                const d2 = n2x * u2x + n2y * u2y + n2z * u2z;
                const g2x = (u2x - n2x * d2) / bl, g2y = (u2y - n2y * d2) / bl, g2z = (u2z - n2z * d2) / bl;
                // ge = normal_derivative(t, el, ds * cross)
                const uex = ds * crx, uey = ds * cry, uez = ds * crz;
                const de = tx * uex + ty * uey + tz * uez;
                const gex = (uex - tx * de) / el, gey = (uey - ty * de) / el, gez = (uez - tz * de) / el;
                const gax = by * g1z - bz * g1y, gay = bz * g1x - bx * g1z, gaz = bx * g1y - by * g1x;
                const gbx = g1y * az - g1z * ay, gby = g1z * ax - g1x * az, gbz = g1x * ay - g1y * ax;
                const gcx = dy * g2z - dz * g2y, gcy = dz * g2x - dx * g2z, gcz = dx * g2y - dy * g2x;
                const gdx = g2y * cz - g2z * cy, gdy = g2z * cx - g2x * cz, gdz = g2x * cy - g2y * cx;
                gradOut[o0] += -gax - gbx; gradOut[o0 + 1] += -gay - gby; gradOut[o0 + 2] += -gaz - gbz;
                gradOut[o1] += -gcx - gdx; gradOut[o1 + 1] += -gcy - gdy; gradOut[o1 + 2] += -gcz - gdz;
                gradOut[o2] += gax + gdx - gex; gradOut[o2 + 1] += gay + gdy - gey; gradOut[o2 + 2] += gaz + gdz - gez;
                gradOut[o3] += gbx + gcx + gex; gradOut[o3 + 1] += gby + gcy + gey; gradOut[o3 + 2] += gbz + gcz + gez;
            }
        }
    }

    // 3. Volumetric Stable Neo-Hookean tetrahedral elasticity (exact `nedo/energy/tet.py`)
    if (mode === 'soft') {
        const { tets, activeTets, tetDmInv, tetVol, tetMu, tetLam } = nedo;
        const nTet = tetVol.length;
        const muOverLam = tetMu / tetLam;
        const constShift = 0.5 * tetMu * muOverLam;
        for (let t = 0; t < nTet; t++) {
            if (activeTets && !activeTets[t])
                continue;
            const vol = tetVol[t];
            if (vol <= 0)
                continue;
            const oi = 3 * tets[4 * t], oj = 3 * tets[4 * t + 1], ok = 3 * tets[4 * t + 2], ol = 3 * tets[4 * t + 3];
            const d00 = x[oj] - x[oi], d10 = x[oj + 1] - x[oi + 1], d20 = x[oj + 2] - x[oi + 2];
            const d01 = x[ok] - x[oi], d11 = x[ok + 1] - x[oi + 1], d21 = x[ok + 2] - x[oi + 2];
            const d02 = x[ol] - x[oi], d12 = x[ol + 1] - x[oi + 1], d22 = x[ol + 2] - x[oi + 2];
            const m = 9 * t;
            const m00 = tetDmInv[m], m01 = tetDmInv[m + 1], m02 = tetDmInv[m + 2];
            const m10 = tetDmInv[m + 3], m11 = tetDmInv[m + 4], m12 = tetDmInv[m + 5];
            const m20 = tetDmInv[m + 6], m21 = tetDmInv[m + 7], m22 = tetDmInv[m + 8];
            // F = Ds * DmInv (columns f0, f1, f2)
            const f0x = d00 * m00 + d01 * m10 + d02 * m20;
            const f0y = d10 * m00 + d11 * m10 + d12 * m20;
            const f0z = d20 * m00 + d21 * m10 + d22 * m20;
            const f1x = d00 * m01 + d01 * m11 + d02 * m21;
            const f1y = d10 * m01 + d11 * m11 + d12 * m21;
            const f1z = d20 * m01 + d21 * m11 + d22 * m21;
            const f2x = d00 * m02 + d01 * m12 + d02 * m22;
            const f2y = d10 * m02 + d11 * m12 + d12 * m22;
            const f2z = d20 * m02 + d21 * m12 + d22 * m22;
            const c0x = f1y * f2z - f1z * f2y, c0y = f1z * f2x - f1x * f2z, c0z = f1x * f2y - f1y * f2x;
            const J = f0x * c0x + f0y * c0y + f0z * c0z;
            const stretch = J - 1.0 - muOverLam;
            const inv1 = f0x * f0x + f0y * f0y + f0z * f0z + f1x * f1x + f1y * f1y + f1z * f1z + f2x * f2x + f2y * f2y + f2z * f2z;
            eTet += vol * (0.5 * tetMu * (inv1 - 3.0) + 0.5 * tetLam * stretch * stretch - constShift);
            if (computeGrad) {
                const c1x = f2y * f0z - f2z * f0y, c1y = f2z * f0x - f2x * f0z, c1z = f2x * f0y - f2y * f0x;
                const c2x = f0y * f1z - f0z * f1y, c2y = f0z * f1x - f0x * f1z, c2z = f0x * f1y - f0y * f1x;
                const pr = tetLam * stretch;
                const p0x = tetMu * f0x + pr * c0x, p0y = tetMu * f0y + pr * c0y, p0z = tetMu * f0z + pr * c0z;
                const p1x = tetMu * f1x + pr * c1x, p1y = tetMu * f1y + pr * c1y, p1z = tetMu * f1z + pr * c1z;
                const p2x = tetMu * f2x + pr * c2x, p2y = tetMu * f2y + pr * c2y, p2z = tetMu * f2z + pr * c2z;
                // H = vol * P * DmInv^T
                const gjx = vol * (p0x * m00 + p1x * m01 + p2x * m02);
                const gjy = vol * (p0y * m00 + p1y * m01 + p2y * m02);
                const gjz = vol * (p0z * m00 + p1z * m01 + p2z * m02);
                const gkx = vol * (p0x * m10 + p1x * m11 + p2x * m12);
                const gky = vol * (p0y * m10 + p1y * m11 + p2y * m12);
                const gkz = vol * (p0z * m10 + p1z * m11 + p2z * m12);
                const glx = vol * (p0x * m20 + p1x * m21 + p2x * m22);
                const gly = vol * (p0y * m20 + p1y * m21 + p2y * m22);
                const glz = vol * (p0z * m20 + p1z * m21 + p2z * m22);
                gradOut[oi] -= gjx + gkx + glx; gradOut[oi + 1] -= gjy + gky + gly; gradOut[oi + 2] -= gjz + gkz + glz;
                gradOut[oj] += gjx; gradOut[oj + 1] += gjy; gradOut[oj + 2] += gjz;
                gradOut[ok] += gkx; gradOut[ok + 1] += gky; gradOut[ok + 2] += gkz;
                gradOut[ol] += glx; gradOut[ol + 1] += gly; gradOut[ol + 2] += glz;
            }
        }
    }

    // 4. Stitching constraints (exact `nedo/energy/stitch.py`)
    if (nedo.stitches && nedo.stitches.length) {
        const { stitches, stitchRatios, stitchStiffness } = nedo;
        const nS = stitchRatios.length;
        for (let s = 0; s < nS; s++) {
            const oi = 3 * stitches[3 * s], oj = 3 * stitches[3 * s + 1], ok = 3 * stitches[3 * s + 2];
            const r = stitchRatios[s];
            const gx = (x[oi] - x[oj]) - r * (x[ok] - x[oj]);
            const gy = (x[oi + 1] - x[oj + 1]) - r * (x[ok + 1] - x[oj + 1]);
            const gz = (x[oi + 2] - x[oj + 2]) - r * (x[ok + 2] - x[oj + 2]);
            eStitch += 0.5 * stitchStiffness * (gx * gx + gy * gy + gz * gz);
            if (computeGrad) {
                const fx = stitchStiffness * gx, fy = stitchStiffness * gy, fz = stitchStiffness * gz;
                gradOut[oi] += fx; gradOut[oi + 1] += fy; gradOut[oi + 2] += fz;
                const wj = -(1.0 - r);
                gradOut[oj] += wj * fx; gradOut[oj + 1] += wj * fy; gradOut[oj + 2] += wj * fz;
                gradOut[ok] += -r * fx; gradOut[ok + 1] += -r * fy; gradOut[ok + 2] += -r * fz;
            }
        }
    }

    // 5. Self / multi-layer VT & EE contact + friction
    const cPairs = env.contactPairs;
    const cRad = config.contact_radius;
    const cK = config.contact_stiffness;
    const muSelf = config.cloth_friction ?? muBody;
    if (cPairs && cK > 0 && cRad > 0) {
        const { faces, edges } = nedo;
        const { vtVerts, vtFaces, eeA, eeB } = cPairs;
        for (let p = 0; p < vtVerts.length; p++) {
            const v = vtVerts[p], f = vtFaces[p];
            const t0 = faces[3 * f], t1 = faces[3 * f + 1], t2 = faces[3 * f + 2];
            const ov = 3 * v, o0 = 3 * t0, o1 = 3 * t1, o2 = 3 * t2;
            triangleClosestPoint(
                x[o0], x[o0 + 1], x[o0 + 2],
                x[o1], x[o1 + 1], x[o1 + 2],
                x[o2], x[o2 + 1], x[o2 + 2],
                x[ov], x[ov + 1], x[ov + 2],
                _triTmp,
            );
            const sx = x[ov] - _triTmp[0], sy = x[ov + 1] - _triTmp[1], sz = x[ov + 2] - _triTmp[2];
            const dist = Math.hypot(sx, sy, sz);
            if (dist >= cRad || dist <= 1e-12)
                continue;
            contactPotential(dist, cRad, cK, _cpOut);
            const cVal = _cpOut[0], cLoad = _cpOut[1];
            const nx = sx / dist, ny = sy / dist, nz = sz / dist;
            const w0 = 1.0, w1 = -_triTmp[3], w2 = -_triTmp[4], w3 = -_triTmp[5];
            const rx = w0 * (x[ov] - prevX[ov]) + w1 * (x[o0] - prevX[o0]) + w2 * (x[o1] - prevX[o1]) + w3 * (x[o2] - prevX[o2]);
            const ry = w0 * (x[ov + 1] - prevX[ov + 1]) + w1 * (x[o0 + 1] - prevX[o0 + 1]) + w2 * (x[o1 + 1] - prevX[o1 + 1]) + w3 * (x[o2 + 1] - prevX[o2 + 1]);
            const rz = w0 * (x[ov + 2] - prevX[ov + 2]) + w1 * (x[o0 + 2] - prevX[o0 + 2]) + w2 * (x[o1 + 2] - prevX[o1 + 2]) + w3 * (x[o2 + 2] - prevX[o2 + 2]);
            frictionWork(rx, ry, rz, nx, ny, nz, muSelf * cLoad, fEps, _fwOut);
            eSelfC += cVal;
            eSelfF += _fwOut[0];
            if (computeGrad) {
                const fx = -cLoad * nx + _fwOut[1], fy = -cLoad * ny + _fwOut[2], fz = -cLoad * nz + _fwOut[3];
                gradOut[ov] += w0 * fx; gradOut[ov + 1] += w0 * fy; gradOut[ov + 2] += w0 * fz;
                gradOut[o0] += w1 * fx; gradOut[o0 + 1] += w1 * fy; gradOut[o0 + 2] += w1 * fz;
                gradOut[o1] += w2 * fx; gradOut[o1 + 1] += w2 * fy; gradOut[o1 + 2] += w2 * fz;
                gradOut[o2] += w3 * fx; gradOut[o2 + 1] += w3 * fy; gradOut[o2 + 2] += w3 * fz;
            }
        }
        const edgeEps = config.edge_eps;
        for (let p = 0; p < eeA.length; p++) {
            const ea = eeA[p], eb = eeB[p];
            const a0 = edges[2 * ea], a1 = edges[2 * ea + 1], b0 = edges[2 * eb], b1 = edges[2 * eb + 1];
            const oa0 = 3 * a0, oa1 = 3 * a1, ob0 = 3 * b0, ob1 = 3 * b1;
            closestPointEdgeEdge(
                x[oa0], x[oa0 + 1], x[oa0 + 2], x[oa1], x[oa1 + 1], x[oa1 + 2],
                x[ob0], x[ob0 + 1], x[ob0 + 2], x[ob1], x[ob1 + 1], x[ob1 + 2],
                edgeEps, _eeTmp,
            );
            const s = _eeTmp[0], t = _eeTmp[1];
            const w0 = 1.0 - s, w1 = s, w2 = t - 1.0, w3 = -t;
            const sx = w0 * x[oa0] + w1 * x[oa1] + w2 * x[ob0] + w3 * x[ob1];
            const sy = w0 * x[oa0 + 1] + w1 * x[oa1 + 1] + w2 * x[ob0 + 1] + w3 * x[ob1 + 1];
            const sz = w0 * x[oa0 + 2] + w1 * x[oa1 + 2] + w2 * x[ob0 + 2] + w3 * x[ob1 + 2];
            const dist = Math.hypot(sx, sy, sz);
            if (dist >= cRad || dist <= 1e-12)
                continue;
            contactPotential(dist, cRad, cK, _cpOut);
            const cVal = _cpOut[0], cLoad = _cpOut[1];
            const nx = sx / dist, ny = sy / dist, nz = sz / dist;
            const rx = w0 * (x[oa0] - prevX[oa0]) + w1 * (x[oa1] - prevX[oa1]) + w2 * (x[ob0] - prevX[ob0]) + w3 * (x[ob1] - prevX[ob1]);
            const ry = w0 * (x[oa0 + 1] - prevX[oa0 + 1]) + w1 * (x[oa1 + 1] - prevX[oa1 + 1]) + w2 * (x[ob0 + 1] - prevX[ob0 + 1]) + w3 * (x[ob1 + 1] - prevX[ob1 + 1]);
            const rz = w0 * (x[oa0 + 2] - prevX[oa0 + 2]) + w1 * (x[oa1 + 2] - prevX[oa1 + 2]) + w2 * (x[ob0 + 2] - prevX[ob0 + 2]) + w3 * (x[ob1 + 2] - prevX[ob1 + 2]);
            frictionWork(rx, ry, rz, nx, ny, nz, muSelf * cLoad, fEps, _fwOut);
            eSelfC += cVal;
            eSelfF += _fwOut[0];
            if (computeGrad) {
                const fx = -cLoad * nx + _fwOut[1], fy = -cLoad * ny + _fwOut[2], fz = -cLoad * nz + _fwOut[3];
                gradOut[oa0] += w0 * fx; gradOut[oa0 + 1] += w0 * fy; gradOut[oa0 + 2] += w0 * fz;
                gradOut[oa1] += w1 * fx; gradOut[oa1 + 1] += w1 * fy; gradOut[oa1 + 2] += w1 * fz;
                gradOut[ob0] += w2 * fx; gradOut[ob0 + 1] += w2 * fy; gradOut[ob0 + 2] += w2 * fz;
                gradOut[ob1] += w3 * fx; gradOut[ob1 + 1] += w3 * fy; gradOut[ob1 + 2] += w3 * fz;
            }
        }
    }

    const total = eInertia + eGravity + eStretch + eBend + eTet + eStitch + eBodyC + eBodyF + eSelfC + eSelfF;
    return {
        total,
        terms: {
            inertia: eInertia, gravity: eGravity, stretching: eStretch, bending: eBend,
            tet_elasticity: eTet, stitch: eStitch,
            body_contact: eBodyC, body_friction: eBodyF,
            self_contact: eSelfC, self_friction: eSelfF,
        },
    };
}

// ---- Tetrahedralization for volumetric soft bodies ------------------------------------------------------------------

/**
 * Conformal alternating 5-tet-per-voxel decomposition of an (nx x ny x nz) lattice.
 * Alternating parity `(i + j + k) & 1` ensures shared voxel faces have matching diagonals (zero T-junctions).
 */
export function tetrahedralizeLattice(nx, ny, nz) {
    const idx = (i, j, k) => (k * ny + j) * nx + i;
    const tets = [];
    for (let k = 0; k < nz - 1; k++)
        for (let j = 0; j < ny - 1; j++)
            for (let i = 0; i < nx - 1; i++) {
                const v000 = idx(i, j, k), v100 = idx(i + 1, j, k);
                const v010 = idx(i, j + 1, k), v110 = idx(i + 1, j + 1, k);
                const v001 = idx(i, j, k + 1), v101 = idx(i + 1, j, k + 1);
                const v011 = idx(i, j + 1, k + 1), v111 = idx(i + 1, j + 1, k + 1);
                if (((i + j + k) & 1) === 0) {
                    tets.push(
                        v000, v100, v110, v101,
                        v000, v110, v010, v011,
                        v000, v011, v001, v101,
                        v111, v110, v011, v101,
                        v000, v110, v011, v101,
                    );
                }
                else {
                    tets.push(
                        v100, v110, v010, v111,
                        v000, v100, v010, v001,
                        v100, v101, v001, v111,
                        v010, v001, v011, v111,
                        v100, v010, v001, v111,
                    );
                }
            }
    return Int32Array.from(tets);
}

/** Extract outward-oriented boundary triangles of a tetrahedral mesh (faces belonging to exactly one tet). */
export function extractTetBoundaryFaces(tets) {
    const faceMap = new Map();
    const nTet = tets.length / 4;
    // Four outward-oriented local faces of a positively oriented tet (0, 1, 2, 3)
    const F = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
    for (let t = 0; t < nTet; t++) {
        const v = [tets[4 * t], tets[4 * t + 1], tets[4 * t + 2], tets[4 * t + 3]];
        for (let f = 0; f < 4; f++) {
            const a = v[F[f][0]], b = v[F[f][1]], c = v[F[f][2]];
            const sorted = [a, b, c].sort((p, q) => p - q);
            const key = `${sorted[0]},${sorted[1]},${sorted[2]}`;
            if (faceMap.has(key))
                faceMap.delete(key);
            else
                faceMap.set(key, [a, b, c]);
        }
    }
    const out = [];
    for (const tri of faceMap.values())
        out.push(tri[0], tri[1], tri[2]);
    return Int32Array.from(out);
}

function invertMat3(a00, a01, a02, a10, a11, a12, a20, a21, a22, out, off) {
    const c00 = a11 * a22 - a12 * a21;
    const c01 = -(a10 * a22 - a12 * a20);
    const c02 = a10 * a21 - a11 * a20;
    const det = a00 * c00 + a01 * c01 + a02 * c02;
    if (Math.abs(det) < 1e-24)
        return 0;
    const inv = 1.0 / det;
    out[off] = c00 * inv;
    out[off + 1] = -(a01 * a22 - a02 * a21) * inv;
    out[off + 2] = (a01 * a12 - a02 * a11) * inv;
    out[off + 3] = c01 * inv;
    out[off + 4] = (a00 * a22 - a02 * a20) * inv;
    out[off + 5] = -(a00 * a12 - a02 * a10) * inv;
    out[off + 6] = c02 * inv;
    out[off + 7] = -(a00 * a21 - a01 * a20) * inv;
    out[off + 8] = (a00 * a11 - a01 * a10) * inv;
    return det;
}

// ---- Cloth & Soft Builders ------------------------------------------------------------------------------------------

function resolveNedoConfig(raw, spec) {
    const n = raw ?? {};
    return {
        iterations: n.iterations ?? spec.iterations ?? NEDO_DEFAULTS.iterations,
        dat: n.dat ?? NEDO_DEFAULTS.dat,
        query_radius: n.query_radius ?? Math.max(NEDO_DEFAULTS.query_radius, (spec.radius ?? 0.002) * 4),
        dat_gamma: n.dat_gamma ?? NEDO_DEFAULTS.dat_gamma,
        contact_radius: n.contact_radius ?? Math.max(NEDO_DEFAULTS.contact_radius, (spec.radius ?? 0.001) * 2),
        contact_stiffness: n.contact_stiffness ?? NEDO_DEFAULTS.contact_stiffness,
        body_contact_radius: n.body_contact_radius ?? Math.max(NEDO_DEFAULTS.body_contact_radius, spec.radius ?? 0.002),
        body_contact_stiffness: n.body_contact_stiffness ?? NEDO_DEFAULTS.body_contact_stiffness,
        friction_eps: n.friction_eps ?? NEDO_DEFAULTS.friction_eps,
        damping_rate: n.damping_rate ?? spec.damping ?? NEDO_DEFAULTS.damping_rate,
        filter_rings: n.filter_rings ?? NEDO_DEFAULTS.filter_rings,
        edge_eps: n.edge_eps ?? NEDO_DEFAULTS.edge_eps,
        cloth_friction: n.cloth_friction ?? spec.friction ?? 0.4,
        tri_ke: n.tri_ke ?? null,
        tri_ka: n.tri_ka ?? null,
        young_modulus: n.young_modulus ?? NEDO_DEFAULTS.young_modulus,
        poisson_ratio: n.poisson_ratio ?? NEDO_DEFAULTS.poisson_ratio,
        density: n.density ?? NEDO_DEFAULTS.density,
        step_hz: n.step_hz ?? NEDO_DEFAULTS.step_hz,
    };
}

function parseStitches(stitchSpec) {
    if (!stitchSpec)
        return { stitches: new Int32Array(0), stitchRatios: new Float64Array(0), stitchStiffness: NEDO_DEFAULTS.stitch_stiffness, extraEdges: null };
    const pairs = stitchSpec.pairs ?? stitchSpec;
    const k = stitchSpec.stiffness ?? NEDO_DEFAULTS.stitch_stiffness;
    const stitches = new Int32Array(3 * pairs.length);
    const ratios = new Float64Array(pairs.length);
    const extra = [];
    for (let s = 0; s < pairs.length; s++) {
        const p = pairs[s];
        if (p.length === 2) {
            stitches[3 * s] = p[0]; stitches[3 * s + 1] = p[1]; stitches[3 * s + 2] = p[1];
            ratios[s] = 0;
            extra.push(p[0], p[1]);
        }
        else {
            stitches[3 * s] = p[0]; stitches[3 * s + 1] = p[1]; stitches[3 * s + 2] = p[2];
            ratios[s] = p[3] ?? 0.5;
            extra.push(p[0], p[1], p[0], p[2]);
        }
    }
    return { stitches, stitchRatios: ratios, stitchStiffness: k, extraEdges: extra };
}

/**
 * Initialize a NeDO cloth particle set (`spec.cloth.solver === 'nedo'`).
 * Builds both `set.cloth` (so CommandAGI's force records, `clothTotals`, `holdCloth`, and `pushBodies` work
 * seamlessly) and `set.nedo` (the neural optimizer + Planar-DAT state).
 */
export function buildNedoCloth(set, spec, add) {
    const c = spec.cloth;
    const fab = { ...DEFAULT_FABRIC, ...(c.fabric ?? {}) };
    let rest;
    if (c.mesh) {
        const V = c.mesh.vertices;
        for (let i = 0; i < V.length; i += 3)
            add(V[i], V[i + 1], V[i + 2]);
        rest = Float64Array.from(c.mesh.rest ?? V);
    }
    else {
        const [nx, ny] = c.n, axes = c.axes ?? 'xz', [w, hgt] = c.size;
        for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++) {
                const a = i / (nx - 1) * w, b = j / (ny - 1) * hgt;
                const d = axes === 'xy' ? [a, b, 0] : axes === 'xz' ? [a, 0, b] : [0, a, b];
                add(c.at[0] + d[0], c.at[1] + d[1], c.at[2] + d[2]);
            }
        rest = Float64Array.from(set.x.subarray(0, 3 * set.count));
    }

    const n = set.count;
    const tris = Int32Array.from(clothTriangles(c));
    const nT = tris.length / 3;
    const [su, sv] = c.rest_scale ?? [1, 1];

    // Rest-frame 2D inverse DmInv for NeDO stretching + S/T for clothForces compatibility
    const dmInv = new Float64Array(4 * nT);
    const S = new Float64Array(3 * nT), T = new Float64Array(3 * nT);
    const area = new Float64Array(nT);
    const mass = new Float64Array(n);
    for (let t = 0; t < nT; t++) {
        const i0 = tris[3 * t], i1 = tris[3 * t + 1], i2 = tris[3 * t + 2];
        const e1x = rest[3 * i1] - rest[3 * i0], e1y = rest[3 * i1 + 1] - rest[3 * i0 + 1], e1z = rest[3 * i1 + 2] - rest[3 * i0 + 2];
        const e2x = rest[3 * i2] - rest[3 * i0], e2y = rest[3 * i2 + 1] - rest[3 * i0 + 1], e2z = rest[3 * i2 + 2] - rest[3 * i0 + 2];
        const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        const nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-18)
            continue;
        const l1 = Math.hypot(e1x, e1y, e1z);
        const ux = e1x / l1, uy = e1y / l1, uz = e1z / l1;
        const nnx = nx / nl, nny = ny / nl, nnz = nz / nl;
        const vx = nny * uz - nnz * uy, vy = nnz * ux - nnx * uz, vz = nnx * uy - nny * ux;
        const p1u = l1 * su, p1v = 0;
        const p2u = (e2x * ux + e2y * uy + e2z * uz) * su;
        const p2v = (e2x * vx + e2y * vy + e2z * vz) * sv;
        const det = p1u * p2v - p2u * p1v;
        if (Math.abs(det) < 1e-24)
            continue;
        const a00 = p2v / det, a10 = -p1v / det, a01 = -p2u / det, a11 = p1u / det;
        // Columns of F = [x1-x0, x2-x0] * Dm^{-1}: dmInv = [dm00, dm10, dm01, dm11]
        dmInv[4 * t] = a00;
        dmInv[4 * t + 1] = a10;
        dmInv[4 * t + 2] = a01;
        dmInv[4 * t + 3] = a11;
        S[3 * t] = -(a00 + a10); S[3 * t + 1] = a00; S[3 * t + 2] = a10;
        T[3 * t] = -(a01 + a11); T[3 * t + 1] = a01; T[3 * t + 2] = a11;
        area[t] = Math.abs(det) * 0.5;
        for (let k = 0; k < 3; k++)
            mass[tris[3 * t + k]] += fab.density * area[t] / 3.0;
    }

    const pins = clothPins(c);
    const pinned = new Uint8Array(n);
    for (let i = 0; i < n; i++)
        set.w[i] = mass[i] > 0 ? 1 / mass[i] : 0;
    for (const i of pins) {
        set.w[i] = 0;
        pinned[i] = 1;
    }

    // Edges & hinges (matching NeDO `bending`: [x0, x1, x2, x3] where x2-x3 is shared edge, x0 and x1 opposite)
    const edgeInfo = clothEdges(tris);
    const edgesFlat = new Int32Array(2 * edgeInfo.n);
    let spacing = Infinity;
    for (let e = 0; e < edgeInfo.n; e++) {
        const a = edgeInfo.a[e], b = edgeInfo.b[e];
        edgesFlat[2 * e] = a;
        edgesFlat[2 * e + 1] = b;
        const l = Math.hypot(rest[3 * b] - rest[3 * a], rest[3 * b + 1] - rest[3 * a + 1], rest[3 * b + 2] - rest[3 * a + 2]);
        if (l > 0 && l < spacing) spacing = l;
    }

    const first = new Int32Array(edgeInfo.n).fill(-1);
    const firstDir = new Int32Array(edgeInfo.n);
    const hingeList = [];
    for (let t = 0; t < nT; t++)
        for (let k = 0; k < 3; k++) {
            const e = edgeInfo.of[3 * t + k];
            const i0 = tris[3 * t + k], i1 = tris[3 * t + (k + 1) % 3], opp = tris[3 * t + (k + 2) % 3];
            if (first[e] === -1) {
                first[e] = opp;
                firstDir[e] = i0 === edgeInfo.a[e] ? 1 : -1;
            }
            else if (first[e] >= 0) {
                // Consistent orientation so rest dihedral = 0 on flat sheet
                if (firstDir[e] === 1)
                    hingeList.push(first[e], opp, edgeInfo.a[e], edgeInfo.b[e]);
                else
                    hingeList.push(opp, first[e], edgeInfo.a[e], edgeInfo.b[e]);
                first[e] = -2;
            }
        }

    let areaSum = 0, areaN = 0;
    for (let t = 0; t < nT; t++)
        if (area[t] > 0) { areaSum += area[t]; areaN++; }
    const cell = areaN ? Math.sqrt(2 * areaSum / areaN) : 0;
    const bendMesh = c.fold === 'fabric' ? fab.bend : Math.max(fab.bend, fab.density * STANDARD_GRAVITY * cell ** 3);

    const nH = hingeList.length / 4;
    const hinges = Int32Array.from(hingeList);
    const hingeWeight = new Float64Array(nH);
    const hingeRest = new Float64Array(nH);
    const hingeDist = new Float64Array(nH);
    for (let h = 0; h < nH; h++) {
        const i0 = hinges[4 * h], i1 = hinges[4 * h + 1], i2 = hinges[4 * h + 2], i3 = hinges[4 * h + 3];
        const o0 = 3 * i0, o1 = 3 * i1, o2 = 3 * i2, o3 = 3 * i3;
        const ax = rest[o2] - rest[o0], ay = rest[o2 + 1] - rest[o0 + 1], az = rest[o2 + 2] - rest[o0 + 2];
        const bx = rest[o3] - rest[o0], by = rest[o3 + 1] - rest[o0 + 1], bz = rest[o3 + 2] - rest[o0 + 2];
        const cx = rest[o3] - rest[o1], cy = rest[o3 + 1] - rest[o1 + 1], cz = rest[o3 + 2] - rest[o1 + 2];
        const dx = rest[o2] - rest[o1], dy = rest[o2 + 1] - rest[o1 + 1], dz = rest[o2 + 2] - rest[o1 + 2];
        const f1x = ay * bz - az * by, f1y = az * bx - ax * bz, f1z = ax * by - ay * bx;
        const f2x = cy * dz - cz * dy, f2y = cz * dx - cx * dz, f2z = cx * dy - cy * dx;
        const ex = rest[o3] - rest[o2], ey = rest[o3 + 1] - rest[o2 + 1], ez = rest[o3 + 2] - rest[o2 + 2];
        const al = Math.hypot(f1x, f1y, f1z), bl = Math.hypot(f2x, f2y, f2z), el = Math.hypot(ex, ey, ez);
        if (al >= 1e-6 && bl >= 1e-6 && el >= 1e-6) {
            const n1x = f1x / al, n1y = f1y / al, n1z = f1z / al;
            const n2x = f2x / bl, n2y = f2y / bl, n2z = f2z / bl;
            const tx = ex / el, ty = ey / el, tz = ez / el;
            const crx = n1y * n2z - n1z * n2y, cry = n1z * n2x - n1x * n2z, crz = n1x * n2y - n1y * n2x;
            hingeRest[h] = Math.atan2(tx * crx + ty * cry + tz * crz, n1x * n2x + n1y * n2y + n1z * n2z);
        }
        const triA = 0.5 * (al + bl);
        hingeWeight[h] = triA > 0 ? bendMesh * 3.0 * (el * el) / triA : 0;
        hingeDist[h] = el > 0 ? 2.0 * triA / (3.0 * el) : 0;
    }

    const load = new Float64Array(3 * n);
    for (const l of c.loads ?? [])
        for (const i of l.vertices)
            for (let d = 0; d < 3; d++)
                load[3 * i + d] += l.force[d];

    const config = resolveNedoConfig(c.nedo, spec);
    const [cu, cv] = stretchPair(fab.stretch).map(tensionCurve);
    const kStretch = 0.5 * (cu.k0 + cv.k0);
    const mu = config.tri_ke ?? Math.max(fab.shear ?? 60, 0.25 * kStretch);
    const bulk = config.tri_ka !== null ? (config.tri_ka + mu) : Math.max(kStretch, mu);
    const slope = (bulk * (1e-10 - 1.0) - mu) / (2.0 * 1e-10);

    const { stitches, stitchRatios, stitchStiffness, extraEdges } = parseStitches(c.nedo?.stitch);
    const activeFaces = new Uint8Array(nT).fill(1);
    const activeHinges = new Uint8Array(nH).fill(1);
    const activeEdges = new Uint8Array(edgeInfo.n).fill(1);
    const graph = buildNedoGraph(n, edgesFlat, activeEdges, extraEdges);
    const { exclRowPtr, exclVerts } = buildExclusionRings(n, graph, config.filter_rings);

    const initScale = getNedoWeights()?.initialScale ?? 1e-4;
    const logInit = Math.log(initScale);

    set.spacing = Number.isFinite(spacing) ? spacing : spec.radius;
    set.nedo = {
        mode: 'cloth',
        n,
        config,
        graph,
        exclRowPtr,
        exclVerts,
        pinned,
        mass,
        load,
        ground: spec.ground !== false,
        bounds: spec.bounds ?? null,
        friction: spec.friction ?? 0.4,
        faces: tris,
        activeFaces,
        dmInv,
        area,
        mu,
        bulk,
        slope,
        hinges,
        activeHinges,
        hingeWeight,
        hingeRest,
        hingeDist,
        hingeYield: fab.yield ? new Float64Array(nH).fill(fab.yield.curvature) : null,
        hardening: fab.hardening ?? 0,
        edges: edgesFlat,
        activeEdges,
        stitches,
        stitchRatios,
        stitchStiffness,
        fractureStrain: c.nedo?.fracture?.strain ?? 0,
        brokenCount: 0,
        accumDt: 0,
        lastEnergy: 0,
        lastResidual: 0,
        history: {
            lastGrad: new Float32Array(3 * n),
            lastUpdate: new Float32Array(3 * n),
            logScale: new Float32Array([logInit, logInit, logInit]),
        },
    };

    // Compatible `set.cloth` structure so `clothForces`, `writeClothForces`, `clothTotals`, `pushBodies`, `particleStats` work identically.
    set.cloth = {
        nT, tris, S, T, A: area, mass, gMax: 0, cu, cv, shear: fab.shear, nH, H: hinges, H0: hingeRest, HK: hingeWeight, HD: hingeDist,
        edges: edgeInfo, bend: fab.bend, bendMesh, cell, hy: set.nedo.hingeYield, hard: set.nedo.hardening,
        pins: Int32Array.from(pins), load,
        fc: new Float64Array(3 * n), press: new Float64Array(n), touch: new Int32Array(n).fill(-2), normal: new Float64Array(3 * n),
        pinR: new Float64Array(3 * pins.length), edgeT: new Float64Array(edgeInfo.n), vPrev: new Float64Array(3 * n), fe: new Float64Array(3 * n),
        on: [], contact: null, limited: false, substepsAsked: 1, strainMax: 0,
    };
    for (let i = 0; i < n; i++) {
        set.s[i] = 0;
        set.tag[i] = -2;
    }
}

/**
 * Initialize a NeDO volumetric soft body (`spec.soft.solver === 'nedo'`).
 * Builds a conformal 5-tet-per-voxel tetrahedral mesh (or uses custom `spec.soft.mesh`) with Stable Neo-Hookean
 * elasticity, boundary surface contact, Planar-DAT, and two-way rigid body contact impulses.
 */
export function buildNedoSoft(set, spec, add) {
    const c = spec.soft;
    const sphereMap = ([x, y, z]) => [
        x * Math.sqrt(1 - y * y / 2 - z * z / 2 + y * y * z * z / 3),
        y * Math.sqrt(1 - z * z / 2 - x * x / 2 + z * z * x * x / 3),
        z * Math.sqrt(1 - x * x / 2 - y * y / 2 + x * x * y * y / 3),
    ];

    let tets;
    let spacing;
    if (c.mesh) {
        const V = c.mesh.vertices;
        for (let i = 0; i < V.length; i += 3)
            add(V[i], V[i + 1], V[i + 2]);
        tets = Int32Array.from(c.mesh.tets);
        spacing = spec.radius ?? 0.02;
    }
    else {
        const [nx, ny, nz] = c.n;
        for (let k = 0; k < nz; k++)
            for (let j = 0; j < ny; j++)
                for (let i = 0; i < nx; i++) {
                    const u = [i / (nx - 1) * 2 - 1, j / (ny - 1) * 2 - 1, k / (nz - 1) * 2 - 1];
                    const q = c.shape === 'sphere' ? sphereMap(u) : u;
                    add(c.at[0] + q[0] * c.half[0], c.at[1] + q[1] * c.half[1], c.at[2] + q[2] * c.half[2]);
                }
        tets = tetrahedralizeLattice(nx, ny, nz);
        spacing = Math.min(...c.half.map((h, d) => 2 * h / (c.n[d] - 1)));
    }

    const n = set.count;
    const rest = Float64Array.from(set.x.subarray(0, 3 * n));
    const config = resolveNedoConfig(c.nedo, spec);
    const E = config.young_modulus;
    const nu = Math.max(0.01, Math.min(0.49, config.poisson_ratio));
    const tetMu = E / (2.0 * (1.0 + nu));
    const tetLam = (E * nu) / ((1.0 + nu) * (1.0 - 2.0 * nu)) + tetMu; // Stable Neo-Hookean lame_shift

    const nTet = tets.length / 4;
    const tetDmInv = new Float64Array(9 * nTet);
    const tetVol = new Float64Array(nTet);
    const mass = new Float64Array(n);
    const edgeSet = new Map();
    const edgeList = [];
    const addEdge = (a, b) => {
        const lo = Math.min(a, b), hi = Math.max(a, b);
        const key = lo * 1048576 + hi;
        if (!edgeSet.has(key)) {
            edgeSet.set(key, edgeList.length / 2);
            edgeList.push(lo, hi);
        }
    };

    for (let t = 0; t < nTet; t++) {
        let i0 = tets[4 * t], i1 = tets[4 * t + 1], i2 = tets[4 * t + 2], i3 = tets[4 * t + 3];
        const o0 = 3 * i0, o1 = 3 * i1, o2 = 3 * i2, o3 = 3 * i3;
        let det = invertMat3(
            rest[o1] - rest[o0], rest[o2] - rest[o0], rest[o3] - rest[o0],
            rest[o1 + 1] - rest[o0 + 1], rest[o2 + 1] - rest[o0 + 1], rest[o3 + 1] - rest[o0 + 1],
            rest[o1 + 2] - rest[o0 + 2], rest[o2 + 2] - rest[o0 + 2], rest[o3 + 2] - rest[o0 + 2],
            tetDmInv, 9 * t,
        );
        if (det < 0) {
            // Flip orientation so det(Dm) > 0
            tets[4 * t + 2] = i3;
            tets[4 * t + 3] = i2;
            const tmp = i2; i2 = i3; i3 = tmp;
            const o2n = 3 * i2, o3n = 3 * i3;
            det = invertMat3(
                rest[o1] - rest[o0], rest[o2n] - rest[o0], rest[o3n] - rest[o0],
                rest[o1 + 1] - rest[o0 + 1], rest[o2n + 1] - rest[o0 + 1], rest[o3n + 1] - rest[o0 + 1],
                rest[o1 + 2] - rest[o0 + 2], rest[o2n + 2] - rest[o0 + 2], rest[o3n + 2] - rest[o0 + 2],
                tetDmInv, 9 * t,
            );
        }
        const vol = Math.abs(det) / 6.0;
        tetVol[t] = vol;
        const mShare = config.density * vol * 0.25;
        mass[i0] += mShare; mass[i1] += mShare; mass[i2] += mShare; mass[i3] += mShare;
        addEdge(i0, i1); addEdge(i0, i2); addEdge(i0, i3); addEdge(i1, i2); addEdge(i1, i3); addEdge(i2, i3);
    }

    const pinned = new Uint8Array(n);
    const pins = Array.isArray(c.pin) ? c.pin : [];
    for (let i = 0; i < n; i++)
        set.w[i] = mass[i] > 0 ? 1 / mass[i] : 0;
    for (const p of pins) {
        if (p >= 0 && p < n) {
            pinned[p] = 1;
            set.w[p] = 0;
        }
    }

    const tetEdges = Int32Array.from(edgeList);
    const surfaceFaces = extractTetBoundaryFaces(tets);
    const surfEdgeInfo = clothEdges(surfaceFaces);
    const surfaceEdges = new Int32Array(2 * surfEdgeInfo.n);
    for (let e = 0; e < surfEdgeInfo.n; e++) {
        surfaceEdges[2 * e] = surfEdgeInfo.a[e];
        surfaceEdges[2 * e + 1] = surfEdgeInfo.b[e];
    }

    const activeTets = new Uint8Array(nTet).fill(1);
    const graph = buildNedoGraph(n, tetEdges);
    const { exclRowPtr, exclVerts } = buildExclusionRings(n, graph, config.filter_rings);
    const initScale = getNedoWeights()?.initialScale ?? 1e-4;
    const logInit = Math.log(initScale);

    set.spacing = spacing;
    set.rest = rest;
    set.rot = [0, 0, 0, 1];
    set.nedo = {
        mode: 'soft',
        n,
        config,
        graph,
        exclRowPtr,
        exclVerts,
        pinned,
        mass,
        load: null,
        ground: spec.ground !== false,
        bounds: spec.bounds ?? null,
        friction: spec.friction ?? 0.5,
        tets,
        activeTets,
        tetDmInv,
        tetVol,
        tetMu,
        tetLam,
        faces: surfaceFaces,
        activeFaces: null,
        edges: surfaceEdges,
        activeEdges: null,
        tetEdges,
        stitches: null,
        stitchRatios: null,
        stitchStiffness: 0,
        fractureStrain: c.nedo?.fracture?.strain ?? 0,
        brokenCount: 0,
        accumDt: 0,
        lastEnergy: 0,
        lastResidual: 0,
        contact: null,
        history: {
            lastGrad: new Float32Array(3 * n),
            lastUpdate: new Float32Array(3 * n),
            logScale: new Float32Array([logInit, logInit, logInit]),
        },
    };
}

// ---- Boundary hard-safety clamp (ground, bounds, rigid bodies) ------------------------------------------------------

function enforceRigidBoundaries(nedo, x, prevX, bodies, pushOutOfBody) {
    const { n, pinned, ground, bounds, config } = nedo;
    const r = config.body_contact_radius * 0.5;
    for (let i = 0; i < n; i++) {
        if (pinned[i])
            continue;
        const o = 3 * i;
        if (ground && x[o + 2] < r)
            x[o + 2] = r;
        if (bounds) {
            const [lo, hi] = bounds;
            for (let d = 0; d < 3; d++) {
                if (x[o + d] < lo[d] + r) x[o + d] = lo[d] + r;
                else if (x[o + d] > hi[d] - r) x[o + d] = hi[d] - r;
            }
        }
        for (let bi = 0; bi < bodies.length; bi++) {
            if (pushOutOfBody(bodies[bi], x[o], x[o + 1], x[o + 2], r, _bodyTmp)) {
                x[o] = _bodyTmp[0];
                x[o + 1] = _bodyTmp[1];
                x[o + 2] = _bodyTmp[2];
            }
        }
    }
    void prevX;
}

// ---- Post-step plasticity & brittle fracture ------------------------------------------------------------------------

function applyPostStepMechanics(nedo, x) {
    // 1. Cloth hinge plasticity (if fabric.yield is configured)
    if (nedo.mode === 'cloth' && nedo.hingeYield) {
        const { hinges, activeHinges, hingeRest, hingeDist, hingeYield, hardening } = nedo;
        const nH = hingeRest.length;
        for (let h = 0; h < nH; h++) {
            if (activeHinges && !activeHinges[h])
                continue;
            const hd = hingeDist[h];
            if (hd <= 0)
                continue;
            const o0 = 3 * hinges[4 * h], o1 = 3 * hinges[4 * h + 1], o2 = 3 * hinges[4 * h + 2], o3 = 3 * hinges[4 * h + 3];
            const ax = x[o2] - x[o0], ay = x[o2 + 1] - x[o0 + 1], az = x[o2 + 2] - x[o0 + 2];
            const bx = x[o3] - x[o0], by = x[o3 + 1] - x[o0 + 1], bz = x[o3 + 2] - x[o0 + 2];
            const cx = x[o3] - x[o1], cy = x[o3 + 1] - x[o1 + 1], cz = x[o3 + 2] - x[o1 + 2];
            const dx = x[o2] - x[o1], dy = x[o2 + 1] - x[o1 + 1], dz = x[o2 + 2] - x[o1 + 2];
            const f1x = ay * bz - az * by, f1y = az * bx - ax * bz, f1z = ax * by - ay * bx;
            const f2x = cy * dz - cz * dy, f2y = cz * dx - cx * dz, f2z = cx * dy - cy * dx;
            const ex = x[o3] - x[o2], ey = x[o3 + 1] - x[o2 + 1], ez = x[o3 + 2] - x[o2 + 2];
            const al = Math.hypot(f1x, f1y, f1z), bl = Math.hypot(f2x, f2y, f2z), el = Math.hypot(ex, ey, ez);
            if (al < 1e-6 || bl < 1e-6 || el < 1e-6)
                continue;
            const n1x = f1x / al, n1y = f1y / al, n1z = f1z / al;
            const n2x = f2x / bl, n2y = f2y / bl, n2z = f2z / bl;
            const tx = ex / el, ty = ey / el, tz = ez / el;
            const crx = n1y * n2z - n1z * n2y, cry = n1z * n2x - n1x * n2z, crz = n1x * n2y - n1y * n2x;
            let dth = Math.atan2(tx * crx + ty * cry + tz * crz, n1x * n2x + n1y * n2y + n1z * n2z) - hingeRest[h];
            if (dth > Math.PI) dth -= 2 * Math.PI;
            else if (dth < -Math.PI) dth += 2 * Math.PI;
            const maxTurn = hingeYield[h] * hd;
            if (Math.abs(dth) > maxTurn) {
                const excess = (Math.abs(dth) - maxTurn) * (1 - hardening);
                hingeRest[h] += Math.sign(dth) * excess;
                hingeYield[h] += (hardening * excess) / hd;
            }
        }
    }

    // 2. Brittle fracture / tearing
    if (nedo.fractureStrain > 0) {
        const thresh = nedo.fractureStrain;
        let fractured = false;
        if (nedo.mode === 'cloth') {
            const { faces, activeFaces, dmInv, area } = nedo;
            for (let f = 0; f < area.length; f++) {
                if (!activeFaces[f] || area[f] <= 0)
                    continue;
                const oi = 3 * faces[3 * f], oj = 3 * faces[3 * f + 1], ok = 3 * faces[3 * f + 2];
                const ax = x[oj] - x[oi], ay = x[oj + 1] - x[oi + 1], az = x[oj + 2] - x[oi + 2];
                const bx = x[ok] - x[oi], by = x[ok + 1] - x[oi + 1], bz = x[ok + 2] - x[oi + 2];
                const dm00 = dmInv[4 * f], dm10 = dmInv[4 * f + 1], dm01 = dmInv[4 * f + 2], dm11 = dmInv[4 * f + 3];
                const f0x = ax * dm00 + bx * dm10, f0y = ay * dm00 + by * dm10, f0z = az * dm00 + bz * dm10;
                const f1x = ax * dm01 + bx * dm11, f1y = ay * dm01 + by * dm11, f1z = az * dm01 + bz * dm11;
                const i1 = f0x * f0x + f0y * f0y + f0z * f0z + f1x * f1x + f1y * f1y + f1z * f1z;
                const crx = f0y * f1z - f0z * f1y, cry = f0z * f1x - f0x * f1z, crz = f0x * f1y - f0y * f1x;
                const j2 = crx * crx + cry * cry + crz * crz;
                const disc = Math.sqrt(Math.max(0, i1 * i1 - 4 * j2));
                const sMax = Math.sqrt(Math.max(0, 0.5 * (i1 + disc)));
                if (sMax - 1.0 > thresh) {
                    activeFaces[f] = 0;
                    nedo.brokenCount++;
                    fractured = true;
                }
            }
            if (fractured) {
                // Recompute active edges & hinges from surviving faces and rebuild graph
                const edgeUsed = new Uint8Array(nedo.activeEdges.length);
                const edgeMap = new Map();
                for (let e = 0; e < nedo.activeEdges.length; e++)
                    edgeMap.set(nedo.edges[2 * e] * 1048576 + nedo.edges[2 * e + 1], e);
                for (let f = 0; f < area.length; f++) {
                    if (!activeFaces[f])
                        continue;
                    const a = faces[3 * f], b = faces[3 * f + 1], c = faces[3 * f + 2];
                    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
                        const e = edgeMap.get(Math.min(u, v) * 1048576 + Math.max(u, v));
                        if (e !== undefined) edgeUsed[e] = 1;
                    }
                }
                nedo.activeEdges.set(edgeUsed);
                const { hinges, activeHinges } = nedo;
                for (let h = 0; h < activeHinges.length; h++) {
                    const u = hinges[4 * h + 2], v = hinges[4 * h + 3];
                    const e = edgeMap.get(Math.min(u, v) * 1048576 + Math.max(u, v));
                    if (e === undefined || !edgeUsed[e])
                        activeHinges[h] = 0;
                }
                nedo.graph = buildNedoGraph(nedo.n, nedo.edges, nedo.activeEdges);
                const ex = buildExclusionRings(nedo.n, nedo.graph, nedo.config.filter_rings);
                nedo.exclRowPtr = ex.exclRowPtr;
                nedo.exclVerts = ex.exclVerts;
            }
        }
        else if (nedo.mode === 'soft') {
            const { tets, activeTets, tetDmInv, tetVol } = nedo;
            for (let t = 0; t < tetVol.length; t++) {
                if (!activeTets[t])
                    continue;
                const oi = 3 * tets[4 * t], oj = 3 * tets[4 * t + 1], ok = 3 * tets[4 * t + 2], ol = 3 * tets[4 * t + 3];
                const d00 = x[oj] - x[oi], d10 = x[oj + 1] - x[oi + 1], d20 = x[oj + 2] - x[oi + 2];
                const d01 = x[ok] - x[oi], d11 = x[ok + 1] - x[oi + 1], d21 = x[ok + 2] - x[oi + 2];
                const d02 = x[ol] - x[oi], d12 = x[ol + 1] - x[oi + 1], d22 = x[ol + 2] - x[oi + 2];
                const m = 9 * t;
                const f0x = d00 * tetDmInv[m] + d01 * tetDmInv[m + 3] + d02 * tetDmInv[m + 6];
                const f0y = d10 * tetDmInv[m] + d11 * tetDmInv[m + 3] + d12 * tetDmInv[m + 6];
                const f0z = d20 * tetDmInv[m] + d21 * tetDmInv[m + 3] + d22 * tetDmInv[m + 6];
                const f1x = d00 * tetDmInv[m + 1] + d01 * tetDmInv[m + 4] + d02 * tetDmInv[m + 7];
                const f1y = d10 * tetDmInv[m + 1] + d11 * tetDmInv[m + 4] + d12 * tetDmInv[m + 7];
                const f1z = d20 * tetDmInv[m + 1] + d21 * tetDmInv[m + 4] + d22 * tetDmInv[m + 7];
                const f2x = d00 * tetDmInv[m + 2] + d01 * tetDmInv[m + 5] + d02 * tetDmInv[m + 8];
                const f2y = d10 * tetDmInv[m + 2] + d11 * tetDmInv[m + 5] + d12 * tetDmInv[m + 8];
                const f2z = d20 * tetDmInv[m + 2] + d21 * tetDmInv[m + 5] + d22 * tetDmInv[m + 8];
                const rmsStretch = Math.sqrt((f0x * f0x + f0y * f0y + f0z * f0z + f1x * f1x + f1y * f1y + f1z * f1z + f2x * f2x + f2y * f2y + f2z * f2z) / 3.0);
                if (rmsStretch - 1.0 > thresh) {
                    activeTets[t] = 0;
                    nedo.brokenCount++;
                    fractured = true;
                }
            }
            if (fractured) {
                const aliveEdges = [];
                const seen = new Set();
                for (let t = 0; t < tetVol.length; t++) {
                    if (!activeTets[t])
                        continue;
                    const v = [tets[4 * t], tets[4 * t + 1], tets[4 * t + 2], tets[4 * t + 3]];
                    for (let a = 0; a < 4; a++)
                        for (let b = a + 1; b < 4; b++) {
                            const lo = Math.min(v[a], v[b]), hi = Math.max(v[a], v[b]);
                            const key = lo * 1048576 + hi;
                            if (!seen.has(key)) {
                                seen.add(key);
                                aliveEdges.push(lo, hi);
                            }
                        }
                }
                nedo.tetEdges = Int32Array.from(aliveEdges);
                nedo.graph = buildNedoGraph(nedo.n, nedo.tetEdges);
            }
        }
    }
}

// ---- Main NeDO Time-Stepper (Cloth & Soft) --------------------------------------------------------------------------

/**
 * Advance a NeDO cloth or soft body by `total` seconds using the neural deformable optimizer + Planar-DAT.
 * Compatible with `stepParticles` signature `(set, total, env, pushOutOfBody, shapeBox)`.
 */
export function stepNedo(set, total, env, pushOutOfBody, shapeBox) {
    void shapeBox;
    const nedo = set.nedo;
    const weights = env?.nedoWeights ?? getNedoWeights();
    if (!weights)
        throw Error(`particles ${set.spec.id}: NeDO weights not loaded — call await loadNedoWeights() in browser or registerNedoWeights() first`);

    const { n, config, pinned, history } = nedo;
    const { x, v } = set;
    const sc = getOptimizerScratch(nedo, n, weights.width);
    const { grad, inertial, candidate, proposed, vStart } = sc;

    vStart.set(v.subarray(0, 3 * n));
    if (set.cloth)
        set.cloth.vPrev.set(vStart);

    // Ensure body boxes exist for mesh/hull colliders
    const bodies = env.bodies ?? [];
    for (let bi = 0; bi < bodies.length; bi++) {
        const b = bodies[bi];
        if ((b.shape.type === 'mesh' || b.shape.type === 'hull' || b.shape.type === 'hulls') && !b.box && shapeBox)
            b.box = shapeBox(b.shape);
    }

    const dtStep = config.step_hz > 0 ? 1.0 / config.step_hz : 0;
    if (dtStep > total * 1.05) {
        nedo.accumDt += total;
        if (nedo.accumDt + 1e-9 < dtStep) {
            // Intermediate rigid sub-step: advect free vertices smoothly and clamp rigid boundaries until next NeDO solve.
            for (let i = 0; i < n; i++) {
                const o = 3 * i;
                if (!pinned[i]) {
                    x[o] += v[o] * total;
                    x[o + 1] += v[o + 1] * total;
                    x[o + 2] += v[o + 2] * total;
                }
                set.age[i] += total;
            }
            enforceRigidBoundaries(nedo, x, x, bodies, pushOutOfBody);
            if (set.cloth)
                set.cloth.contact = null;
            nedo.contact = null;
            set.t += total;
            return 0;
        }
        total = nedo.accumDt;
        nedo.accumDt = 0;
    }

    const dt = total;
    const damp = config.damping_rate > 0 ? Math.exp(-config.damping_rate * dt) : 1.0;

    // 1. Inertial target: x + dt * damp * v (pinned vertices stay at x, which `holdCloth` already updated)
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        if (pinned[i]) {
            inertial[o] = x[o];
            inertial[o + 1] = x[o + 1];
            inertial[o + 2] = x[o + 2];
            candidate[o] = x[o];
            candidate[o + 1] = x[o + 1];
            candidate[o + 2] = x[o + 2];
        }
        else {
            inertial[o] = x[o] + dt * damp * v[o];
            inertial[o + 1] = x[o + 1] + dt * damp * v[o + 1];
            inertial[o + 2] = x[o + 2] + dt * damp * v[o + 2];
            candidate[o] = x[o];
            candidate[o + 1] = x[o + 1];
            candidate[o + 2] = x[o + 2];
        }
    }

    // 2. Contact snapshot at start of step + initial Planar-DAT projection toward inertial target
    const makeSnapshot = refPos => ({
        reference: Float64Array.from(refPos),
        contacts: detectSelfContactPairs(
            refPos, n, nedo.faces, nedo.activeFaces, nedo.edges, nedo.activeEdges,
            nedo.exclRowPtr, nedo.exclVerts, config.query_radius,
        ),
    });

    let snapshot = makeSnapshot(candidate);
    if (config.dat) {
        for (let pass = 0; pass < 8; pass++) {
            const needsRefresh = projectDAT(snapshot, inertial, candidate, nedo.faces, nedo.edges, config.query_radius, config.dat_gamma, proposed, sc);
            candidate.set(proposed);
            if (!needsRefresh)
                break;
            snapshot = makeSnapshot(candidate);
        }
    }
    else {
        candidate.set(inertial);
    }
    enforceRigidBoundaries(nedo, candidate, x, bodies, pushOutOfBody);

    // 3. LearnedOptimizer iterations with Planar-DAT truncation
    const iters = Math.max(1, config.iterations);
    const stepEnv = { gravity: env.gravity, bodies, contactPairs: snapshot.contacts };
    let lastEval = null;
    for (let it = 0; it < iters; it++) {
        stepEnv.contactPairs = snapshot.contacts;
        evaluateNedoObjective(nedo, candidate, inertial, x, dt, stepEnv, pushOutOfBody, grad, null);
        const { update, rawGrad, nextLogScale } = forwardNedoOptimizer(weights, grad, pinned, nedo.graph, history, sc);

        for (let i = 0; i < n; i++) {
            const o = 3 * i;
            if (pinned[i]) {
                proposed[o] = candidate[o];
                proposed[o + 1] = candidate[o + 1];
                proposed[o + 2] = candidate[o + 2];
            }
            else {
                proposed[o] = candidate[o] + update[o];
                proposed[o + 1] = candidate[o + 1] + update[o + 1];
                proposed[o + 2] = candidate[o + 2] + update[o + 2];
            }
        }

        if (config.dat) {
            const prevCand = Float64Array.from(candidate);
            const needsRefresh = projectDAT(snapshot, proposed, prevCand, nedo.faces, nedo.edges, config.query_radius, config.dat_gamma, candidate, sc);
            enforceRigidBoundaries(nedo, candidate, x, bodies, pushOutOfBody);
            for (let i = 0; i < 3 * n; i++)
                history.lastUpdate[i] = candidate[i] - prevCand[i];
            if (needsRefresh)
                snapshot = makeSnapshot(candidate);
        }
        else {
            enforceRigidBoundaries(nedo, proposed, x, bodies, pushOutOfBody);
            for (let i = 0; i < 3 * n; i++)
                history.lastUpdate[i] = proposed[i] - candidate[i];
            candidate.set(proposed);
        }
        history.lastGrad.set(rawGrad);
        history.logScale.set(nextLogScale);
    }

    // 4. Final energy + contact force/impulse recording for two-way coupling
    stepEnv.contactPairs = snapshot.contacts;
    const contactJ = bodies.length ? new Float64Array(7 * bodies.length) : null;
    const record = { contactF: sc.contactF, contactN: sc.contactN, contactTouch: sc.contactTouch, J: contactJ };
    lastEval = evaluateNedoObjective(nedo, candidate, inertial, x, dt, stepEnv, pushOutOfBody, grad, record);

    let gradNorm2 = 0;
    for (let i = 0; i < n; i++) {
        if (pinned[i])
            continue;
        const o = 3 * i;
        gradNorm2 += grad[o] * grad[o] + grad[o + 1] * grad[o + 1] + grad[o + 2] * grad[o + 2];
    }
    nedo.lastEnergy = lastEval.total;
    nedo.lastResidual = Math.sqrt(gradNorm2);
    set.potential = lastEval.total - lastEval.terms.inertia;

    // 5. Implicit Euler velocity update & position commit
    for (let i = 0; i < n; i++) {
        const o = 3 * i;
        if (!pinned[i]) {
            v[o] = (candidate[o] - x[o]) / dt;
            v[o + 1] = (candidate[o + 1] - x[o + 1]) / dt;
            v[o + 2] = (candidate[o + 2] - x[o + 2]) / dt;
            x[o] = candidate[o];
            x[o + 1] = candidate[o + 1];
            x[o + 2] = candidate[o + 2];
        }
        set.age[i] += dt;
    }

    // 6. Post-step plasticity & brittle fracture
    applyPostStepMechanics(nedo, x);

    // 7. Populate CommandAGI cloth force & contact records (or soft body contact impulses).
    // Two-way impulse on each rigid body is physically bounded by the deformable element's true inertia/elastic reaction
    // rather than raw penalty-barrier spikes when a loose garment initializes close to a body collider.
    if (set.cloth) {
        set.cloth.touch.set(sc.contactTouch);
        set.cloth.normal.set(sc.contactN);
        set.cloth.contact = null;
        clothForces(set, env.gravity ?? [0, 0, -STANDARD_GRAVITY], dt);
        if (bodies.length) {
            const safeJ = new Float64Array(7 * bodies.length);
            const gMag = Math.hypot(...(env.gravity ?? [0, 0, -STANDARD_GRAVITY])) || STANDARD_GRAVITY;
            for (let i = 0; i < n; i++) {
                const bi = sc.contactTouch[i];
                if (bi < 0 || bi >= bodies.length)
                    continue;
                const o = 3 * i;
                const nx = sc.contactN[o], ny = sc.contactN[o + 1], nz = sc.contactN[o + 2];
                // Raw penalty force on vertex i is sc.contactF; physically bound per-vertex coupling force to
                // the vertex's fabric elastic + weight capacity so stiff contact barriers never launch rigid bodies.
                const fpx = sc.contactF[o], fpy = sc.contactF[o + 1], fpz = sc.contactF[o + 2];
                const fMag = Math.hypot(fpx, fpy, fpz);
                if (fMag <= 1e-12)
                    continue;
                const feMag = Math.hypot(set.cloth.fe[o], set.cloth.fe[o + 1], set.cloth.fe[o + 2]);
                const fCap = Math.max(nedo.mass[i] * (gMag * 4 + 20), feMag + nedo.mass[i] * gMag * 2);
                const scale = fMag > fCap ? fCap / fMag : 1.0;
                // Impulse applied TO body bi is equal-and-opposite to the force on vertex i
                const jx = -fpx * scale * dt, jy = -fpy * scale * dt, jz = -fpz * scale * dt;
                const fn = (fpx * nx + fpy * ny + fpz * nz) * scale;
                const b = bodies[bi];
                const cx = x[o] - nx * config.body_contact_radius - b.p[0];
                const cy = x[o + 1] - ny * config.body_contact_radius - b.p[1];
                const cz = x[o + 2] - nz * config.body_contact_radius - b.p[2];
                const q = 7 * bi;
                safeJ[q] += jx;
                safeJ[q + 1] += jy;
                safeJ[q + 2] += jz;
                safeJ[q + 3] += cy * jz - cz * jy;
                safeJ[q + 4] += cz * jx - cx * jz;
                safeJ[q + 5] += cx * jy - cy * jx;
                safeJ[q + 6] += Math.max(0, fn) * dt;
            }
            set.cloth.contact = { time: dt, J: safeJ };
            // Update `on[b]` totals from the physically bounded impulses
            for (let b = 0; b < bodies.length; b++) {
                const q = 7 * b;
                if (!safeJ[q] && !safeJ[q + 1] && !safeJ[q + 2] && !safeJ[q + 6])
                    continue;
                const e = set.cloth.on[b] ??= { fx: 0, fy: 0, fz: 0, press: 0, area: 0, tx: 0, ty: 0, tz: 0 };
                e.fx = safeJ[q] / dt;
                e.fy = safeJ[q + 1] / dt;
                e.fz = safeJ[q + 2] / dt;
                e.tx = safeJ[q + 3] / dt;
                e.ty = safeJ[q + 4] / dt;
                e.tz = safeJ[q + 5] / dt;
                e.press = safeJ[q + 6] / dt;
            }
        }
    }
    else {
        nedo.contact = contactJ ? { time: dt, J: contactJ } : null;
        for (let i = 0; i < n; i++) {
            const o = 3 * i;
            set.s[i] = Math.hypot(v[o], v[o + 1], v[o + 2]);
            set.tag[i] = sc.contactTouch[i];
        }
    }

    set.t += dt;
    return 1;
}
