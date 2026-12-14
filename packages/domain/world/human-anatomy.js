/**
 * Photorealistic Musculoskeletal, Soft-Tissue Adipose, Weight-Diffusion,
 * Dual-Quaternion Skinning (DQS), Scapulohumeral Rhythm & Pose-Space Deformation.
 *
 * Pure ESM, zero npm dependencies — runs identically in Node.js and browsers.
 *
 * Coordinate conventions (body-local rest space, mm):
 *   +X = anterior (forward: chest, face, toes)
 *   +Y = left lateral (symmetric midline at y = 0; +Y = left, -Y = right)
 *   +Z = superior (upward: feet near minZ, crown at maxZ)
 */

import {
    createParametricAnatomySpec,
    ANATOMY_PRESETS,
    buildSixLayerTissueMap,
    SoftTissueBodySolver,
    deriveMusculoskeletalScaling,
} from './anatomical-body.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0 || 1e-9), 0, 1);
    return t * t * (3 - 2 * t);
};
const gauss = (x, mu, sigma) => {
    const d = (x - mu) / (sigma || 1e-9);
    return Math.exp(-0.5 * d * d);
};

/**
 * Resolve a validated multi-dimensional `ParametricAnatomySpec` from either an explicit
 * `look.anatomy` preset/object or legacy scalar `look` fields (`body`, `height_m`, `muscle`,
 * `weight`, `age` / `age_years`) for 100% backward compatibility.
 */
export function resolveAnatomySpecFromLook(look = {}) {
    if (look && look.anatomy !== undefined && look.anatomy !== null) {
        return createParametricAnatomySpec(look.anatomy);
    }
    const isFem = String(look?.body ?? '').toLowerCase() === 'feminine';
    const statureM = Number.isFinite(look?.height_m) ? look.height_m : (isFem ? 1.66 : 1.78);
    const muscle = clamp(Number(look?.muscle ?? 0.55), 0, 1);
    const bodyWeight = clamp(Number(look?.weight ?? 0.45), 0, 1);
    const ageYears = Number.isFinite(look?.age_years)
        ? look.age_years
        : (Number.isFinite(look?.age) ? 20 + clamp(look.age, 0, 1) * 55 : 32);

    const fat = clamp((bodyWeight - 0.25) / 0.75, 0, 1);
    const leanDef = clamp(muscle * (1 - 0.35 * fat), 0, 1);
    const upperM = clamp((isFem ? 0.68 : 0.85) + (isFem ? 0.48 : 0.72) * leanDef, 0.50, 1.75);
    const lowerM = clamp((isFem ? 0.78 : 0.84) + (isFem ? 0.52 : 0.68) * leanDef, 0.55, 1.75);

    return createParametricAnatomySpec({
        skeletal: {
            statureM,
            shoulderBreadthRatio: isFem ? 0.226 : (0.246 + 0.020 * leanDef),
            ribcageWidthRatio:    isFem ? 0.158 : (0.174 + 0.014 * leanDef),
            ribcageDepthRatio:    isFem ? 0.118 : (0.128 + 0.012 * fat + 0.008 * leanDef),
            pelvicBreadthRatio:   isFem ? 0.188 : 0.160,
            kyphosisRad:          clamp(0.38 + 0.22 * clamp((ageYears - 35) / 45, 0, 1), 0.24, 0.82),
            lordosisRad:          isFem ? 0.64 : 0.54,
        },
        musclePcsa: {
            upperTorso: upperM,
            core:       clamp(0.75 + 0.68 * leanDef, 0.55, 1.70),
            arms:       upperM,
            gluteHip:   lowerM,
            legs:       lowerM,
        },
        adiposeDepots: isFem ? {
            visceral:      0.10 + 0.36 * fat,
            subcutAbdomen: 0.12 + 0.70 * fat,
            flanks:        0.12 + 0.68 * fat,
            gluteofemoral: 0.18 + 1.05 * fat,
            upperBack:     0.10 + 0.45 * fat,
            breast:        0.24 + 0.78 * fat,
            limbs:         0.14 + 0.68 * fat,
        } : {
            visceral:      0.10 + 0.98 * fat,
            subcutAbdomen: 0.10 + 0.92 * fat,
            flanks:        0.10 + 0.88 * fat,
            gluteofemoral: 0.12 + 0.48 * fat,
            upperBack:     0.10 + 0.54 * fat,
            breast:        0.04 + 0.22 * fat,
            limbs:         0.10 + 0.40 * fat,
        },
        tissue: {
            ageYears,
            adiposeCompliance: clamp(0.46 + 0.38 * fat, 0.25, 0.95),
        },
    });
}

export { ANATOMY_PRESETS, createParametricAnatomySpec, buildSixLayerTissueMap, SoftTissueBodySolver, deriveMusculoskeletalScaling };

/**
 * Spatial-hash vertex welder for unindexed triangle soups (mm).
 * Welds vertices within `epsMm` (default 0.15 mm) so UV-split seams are stitched
 * identically for normal smoothing, weight diffusion, and watertight sculpting.
 */
export function weldMeshVertices(positionsMm, epsMm = 0.15) {
    const nVerts = (positionsMm.length / 3) | 0;
    const invCell = 1 / Math.max(1e-4, epsMm * 2);
    const eps2 = epsMm * epsMm;
    const buckets = new Map();
    const v2w = new Int32Array(nVerts);
    const weldedCoords = [];
    let weldedCount = 0;

    for (let i = 0; i < nVerts; i++) {
        const x = positionsMm[3 * i];
        const y = positionsMm[3 * i + 1];
        const z = positionsMm[3 * i + 2];
        const cx = Math.floor(x * invCell);
        const cy = Math.floor(y * invCell);
        const cz = Math.floor(z * invCell);

        let found = -1;
        // Search 3x3x3 neighboring hash cells to guarantee exact epsMm welding across cell boundaries
        outer:
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                for (let dz = -1; dz <= 1; dz++) {
                    const key = `${cx + dx},${cy + dy},${cz + dz}`;
                    const list = buckets.get(key);
                    if (!list) continue;
                    for (let k = 0; k < list.length; k++) {
                        const wid = list[k];
                        const wx = weldedCoords[3 * wid] - x;
                        const wy = weldedCoords[3 * wid + 1] - y;
                        const wz = weldedCoords[3 * wid + 2] - z;
                        if (wx * wx + wy * wy + wz * wz <= eps2) {
                            found = wid;
                            break outer;
                        }
                    }
                }
            }
        }
        if (found < 0) {
            found = weldedCount++;
            weldedCoords.push(x, y, z);
            const key = `${cx},${cy},${cz}`;
            let list = buckets.get(key);
            if (!list) {
                list = [];
                buckets.set(key, list);
            }
            list.push(found);
        }
        v2w[i] = found;
    }

    // Build welded vertex adjacency list from triangles
    const adjSets = Array.from({ length: weldedCount }, () => new Set());
    const w2vLists = Array.from({ length: weldedCount }, () => []);
    for (let i = 0; i < nVerts; i++) {
        w2vLists[v2w[i]].push(i);
    }
    for (let t = 0; t + 2 < nVerts; t += 3) {
        const a = v2w[t];
        const b = v2w[t + 1];
        const c = v2w[t + 2];
        if (a !== b) { adjSets[a].add(b); adjSets[b].add(a); }
        if (b !== c) { adjSets[b].add(c); adjSets[c].add(b); }
        if (c !== a) { adjSets[c].add(a); adjSets[a].add(c); }
    }
    const adj = adjSets.map(s => Int32Array.from(s));
    const weldedPos = Float32Array.from(weldedCoords);
    return { nVerts, weldedCount, v2w, w2vLists, weldedPos, adj };
}

/**
 * Recompute smooth, area-weighted vertex normals across welded vertices.
 * Completely eliminates normal discontinuities along UV-split seams.
 */
export function recomputeWeldedNormals(positionsMm, outNormals, weld = null) {
    const w = weld ?? weldMeshVertices(positionsMm);
    const { nVerts, weldedCount, v2w } = w;
    const acc = new Float64Array(weldedCount * 3);

    for (let t = 0; t + 2 < nVerts; t += 3) {
        const o0 = 3 * t, o1 = 3 * (t + 1), o2 = 3 * (t + 2);
        const e1x = positionsMm[o1] - positionsMm[o0];
        const e1y = positionsMm[o1 + 1] - positionsMm[o0 + 1];
        const e1z = positionsMm[o1 + 2] - positionsMm[o0 + 2];
        const e2x = positionsMm[o2] - positionsMm[o0];
        const e2y = positionsMm[o2 + 1] - positionsMm[o0 + 1];
        const e2z = positionsMm[o2 + 2] - positionsMm[o0 + 2];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;

        for (let k = 0; k < 3; k++) {
            const wi = 3 * v2w[t + k];
            acc[wi] += nx;
            acc[wi + 1] += ny;
            acc[wi + 2] += nz;
        }
    }

    for (let wi = 0; wi < weldedCount; wi++) {
        const o = 3 * wi;
        const len = Math.hypot(acc[o], acc[o + 1], acc[o + 2]) || 1;
        acc[o] /= len;
        acc[o + 1] /= len;
        acc[o + 2] /= len;
    }

    for (let i = 0; i < nVerts; i++) {
        const wi = 3 * v2w[i];
        outNormals[3 * i] = acc[wi];
        outNormals[3 * i + 1] = acc[wi + 1];
        outNormals[3 * i + 2] = acc[wi + 2];
    }
    return outNormals;
}

/**
 * Heal UV-seam vertex color discontinuities by averaging coincident welded vertices
 * and softly blending 1-ring colors only around true UV-seam color steps.
 */
function healSeamColors(colors, weld) {
    if (!colors || !colors.length) return;
    const { nVerts, weldedCount, w2vLists, adj } = weld;
    const wCol = new Float32Array(weldedCount * 3);
    const seamVert = new Uint8Array(weldedCount);

    for (let wi = 0; wi < weldedCount; wi++) {
        const list = w2vLists[wi];
        const m = list.length;
        if (!m) continue;
        let r = 0, g = 0, b = 0;
        let r0 = colors[3 * list[0]], g0 = colors[3 * list[0] + 1], b0 = colors[3 * list[0] + 2];
        let maxDiff = 0;
        for (let k = 0; k < m; k++) {
            const idx = 3 * list[k];
            const cr = colors[idx], cg = colors[idx + 1], cb = colors[idx + 2];
            r += cr; g += cg; b += cb;
            const d = Math.abs(cr - r0) + Math.abs(cg - g0) + Math.abs(cb - b0);
            if (d > maxDiff) maxDiff = d;
        }
        wCol[3 * wi] = r / m;
        wCol[3 * wi + 1] = g / m;
        wCol[3 * wi + 2] = b / m;
        if (maxDiff > 0.012) seamVert[wi] = 1;
    }

    // Dilate seam mask by 2 topological rings so UV-baked lighting steps along the back/flank fade seamlessly
    const band = new Uint8Array(seamVert);
    for (let ring = 0; ring < 2; ring++) {
        const next = new Uint8Array(band);
        for (let wi = 0; wi < weldedCount; wi++) {
            if (!band[wi]) continue;
            const nb = adj[wi];
            for (let k = 0; k < nb.length; k++) next[nb[k]] = 1;
        }
        band.set(next);
    }

    const tmp = new Float32Array(wCol.length);
    for (let pass = 0; pass < 4; pass++) {
        tmp.set(wCol);
        for (let wi = 0; wi < weldedCount; wi++) {
            if (!band[wi]) continue;
            const nb = adj[wi];
            if (!nb.length) continue;
            let ar = 0, ag = 0, ab = 0;
            for (let k = 0; k < nb.length; k++) {
                const j = 3 * nb[k];
                ar += tmp[j]; ag += tmp[j + 1]; ab += tmp[j + 2];
            }
            const inv = 1 / nb.length;
            const blend = seamVert[wi] ? 0.55 : 0.35;
            wCol[3 * wi] = tmp[3 * wi] * (1 - blend) + ar * inv * blend;
            wCol[3 * wi + 1] = tmp[3 * wi + 1] * (1 - blend) + ag * inv * blend;
            wCol[3 * wi + 2] = tmp[3 * wi + 2] * (1 - blend) + ab * inv * blend;
        }
    }

    for (let i = 0; i < nVerts; i++) {
        const wi = 3 * weld.v2w[i];
        colors[3 * i] = wCol[wi];
        colors[3 * i + 1] = wCol[wi + 1];
        colors[3 * i + 2] = wCol[wi + 2];
    }
}

/**
 * Classify body slot names into anatomical bone indices for role-aware weight diffusion,
 * scapulohumeral rhythm, and pose-space muscle deformation.
 */
export function classifyBoneSlots(slots = []) {
    const roles = {
        pelvis: -1, abdomen: -1, chest: -1, neck: -1, head: -1,
        upperArmL: -1, forearmL: -1, handL: -1,
        upperArmR: -1, forearmR: -1, handR: -1,
        thighL: -1, shinL: -1, footL: -1,
        thighR: -1, shinR: -1, footR: -1,
    };
    for (let i = 0; i < slots.length; i++) {
        const s = String(slots[i] ?? '').toLowerCase();
        if (/(?:^|[-_])pelvis$/.test(s)) roles.pelvis = i;
        else if (/(?:^|[-_])abdomen$/.test(s)) roles.abdomen = i;
        else if (/(?:^|[-_])chest$/.test(s)) roles.chest = i;
        else if (/(?:^|[-_])neck$/.test(s)) roles.neck = i;
        else if (/(?:^|[-_])head$/.test(s)) roles.head = i;
        else if (/upper[-_]?arm[-_]?l$/.test(s)) roles.upperArmL = i;
        else if (/forearm[-_]?l$/.test(s)) roles.forearmL = i;
        else if (/hand[-_]?l$/.test(s)) roles.handL = i;
        else if (/upper[-_]?arm[-_]?r$/.test(s)) roles.upperArmR = i;
        else if (/forearm[-_]?r$/.test(s)) roles.forearmR = i;
        else if (/hand[-_]?r$/.test(s)) roles.handR = i;
        else if (/thigh[-_]?l$/.test(s)) roles.thighL = i;
        else if (/shin[-_]?l$/.test(s)) roles.shinL = i;
        else if (/foot[-_]?l$/.test(s)) roles.footL = i;
        else if (/thigh[-_]?r$/.test(s)) roles.thighR = i;
        else if (/shin[-_]?r$/.test(s)) roles.shinR = i;
        else if (/foot[-_]?r$/.test(s)) roles.footR = i;
    }
    return roles;
}

/**
 * Topological Laplacian skinning-weight diffusion across welded vertices.
 *
 * Eliminates rigid single-bone segment boundaries at shoulders, axilla, hips,
 * elbows, knees, and spine while keeping fingertips, toes, and face features crisp
 * and preventing cross-limb bleeding (e.g. left thigh <-> right thigh).
 *
 * Mutates `index` (Uint8Array) and `weight` (Float32Array) in place and returns
 * `{ weld, iterations, maxAdjacentJumpBefore, maxAdjacentJumpAfter }`.
 */
export function diffuseSkinningWeights(positionsMm, index, weight, slots = [], opts = {}) {
    const iterations = opts.iterations ?? 12;
    const lambda = opts.lambda ?? 0.48;
    const weld = opts.weld ?? weldMeshVertices(positionsMm, opts.epsMm ?? 0.15);
    const { nVerts, weldedCount, v2w, w2vLists, adj } = weld;
    const nSlots = Math.max(slots.length, 1);
    const roles = classifyBoneSlots(slots);

    // Gather dense per-welded-vertex bone weights [weldedCount * nSlots]
    let cur = new Float32Array(weldedCount * nSlots);
    for (let wi = 0; wi < weldedCount; wi++) {
        const list = w2vLists[wi];
        const m = list.length || 1;
        const base = wi * nSlots;
        for (let k = 0; k < m; k++) {
            const v = list[k];
            for (let q = 0; q < 4; q++) {
                const wv = weight[4 * v + q];
                const bi = index[4 * v + q];
                if (wv > 0 && bi < nSlots) cur[base + bi] += wv / m;
            }
        }
        // Normalize initial row
        let sum = 0;
        for (let s = 0; s < nSlots; s++) sum += cur[base + s];
        if (sum > 1e-8) {
            for (let s = 0; s < nSlots; s++) cur[base + s] /= sum;
        }
    }

    const measureMaxJump = (arr) => {
        let mj = 0;
        for (let wi = 0; wi < weldedCount; wi++) {
            const nb = adj[wi];
            const bA = wi * nSlots;
            for (let k = 0; k < nb.length; k++) {
                const bB = nb[k] * nSlots;
                let l1 = 0;
                for (let s = 0; s < nSlots; s++) l1 += Math.abs(arr[bA + s] - arr[bB + s]);
                const jump = 0.5 * l1;
                if (jump > mj) mj = jump;
            }
        }
        return mj;
    };
    const maxAdjacentJumpBefore = measureMaxJump(cur);

    // Determine which bone pairs are anatomically adjacent (allowed to blend)
    // and compute per-vertex anatomical diffusion rate:
    // - Stronger around shoulders, hips, elbows, knees, waist/chest-abdomen
    // - Crisp (low diffusion) on fingertips/hands, feet/toes, and upper face/cranium
    const crispBones = new Set([roles.handL, roles.handR, roles.footL, roles.footR, roles.head].filter(x => x >= 0));
    const majorJointBones = new Set([
        roles.chest, roles.abdomen, roles.pelvis,
        roles.upperArmL, roles.upperArmR, roles.forearmL, roles.forearmR,
        roles.thighL, roles.thighR, roles.shinL, roles.shinR,
    ].filter(x => x >= 0));

    // Seed boundary detection: find welded vertices within N hops of a bone-transition edge
    const jointDist = new Int16Array(weldedCount).fill(99);
    const queue = [];
    for (let wi = 0; wi < weldedCount; wi++) {
        const bA = wi * nSlots;
        let domA = 0, domW = -1;
        for (let s = 0; s < nSlots; s++) {
            if (cur[bA + s] > domW) { domW = cur[bA + s]; domA = s; }
        }
        const nb = adj[wi];
        let isBorder = domW < 0.95;
        if (!isBorder) {
            for (let k = 0; k < nb.length; k++) {
                const bB = nb[k] * nSlots;
                if (cur[bB + domA] < 0.85) { isBorder = true; break; }
            }
        }
        if (isBorder) {
            jointDist[wi] = 0;
            queue.push(wi);
        }
    }
    let qh = 0;
    const MAX_HOPS = 7;
    while (qh < queue.length) {
        const u = queue[qh++];
        const d = jointDist[u];
        if (d >= MAX_HOPS) continue;
        const nb = adj[u];
        for (let k = 0; k < nb.length; k++) {
            const v = nb[k];
            if (jointDist[v] > d + 1) {
                jointDist[v] = d + 1;
                queue.push(v);
            }
        }
    }

    // Per-vertex diffusion factor in [0, 1]
    const rate = new Float32Array(weldedCount);
    const shoulderBoost = new Uint8Array(weldedCount);
    for (let wi = 0; wi < weldedCount; wi++) {
        const base = wi * nSlots;
        let crispW = 0;
        let shoulderW = 0;
        let hipW = 0;
        for (const cb of crispBones) crispW += cur[base + cb];
        if (roles.upperArmL >= 0) shoulderW += cur[base + roles.upperArmL];
        if (roles.upperArmR >= 0) shoulderW += cur[base + roles.upperArmR];
        if (roles.chest >= 0 && shoulderW > 0.01) shoulderW += cur[base + roles.chest];
        if (roles.thighL >= 0) hipW += cur[base + roles.thighL];
        if (roles.thighR >= 0) hipW += cur[base + roles.thighR];
        if (roles.pelvis >= 0 && hipW > 0.01) hipW += cur[base + roles.pelvis];

        const d = jointDist[wi];
        // Smooth radial falloff from bone boundaries (wider near shoulder & hip)
        const falloff = d >= MAX_HOPS ? 0.08 : (1.0 - d / (MAX_HOPS + 1));
        let r = lambda * (0.35 + 0.65 * falloff);
        if (shoulderW > 0.25 && d <= 5) {
            r = Math.min(0.72, r * 1.38);
            shoulderBoost[wi] = 1;
        } else if (hipW > 0.25 && d <= 5) {
            r = Math.min(0.68, r * 1.25);
        }
        // Protect fingertips, toes, and face from excessive blur (allow only narrow wrist/ankle/neck blend)
        if (crispW > 0.65) {
            r *= d <= 1 ? 0.45 : 0.12;
        }
        // Keep purely interior rigid bone caps clean
        if (majorJointBones.size > 0 && d > 5) r *= 0.25;
        rate[wi] = clamp(r, 0, 0.75);
    }

    // Left/Right side protection masks so left limbs never contaminate right limbs across midline
    const leftSet = new Set([roles.upperArmL, roles.forearmL, roles.handL, roles.thighL, roles.shinL, roles.footL].filter(x => x >= 0));
    const rightSet = new Set([roles.upperArmR, roles.forearmR, roles.handR, roles.thighR, roles.shinR, roles.footR].filter(x => x >= 0));

    let next = new Float32Array(cur.length);
    for (let it = 0; it < iterations; it++) {
        for (let wi = 0; wi < weldedCount; wi++) {
            const base = wi * nSlots;
            const nb = adj[wi];
            const a = rate[wi];
            if (!nb.length || a <= 1e-4) {
                for (let s = 0; s < nSlots; s++) next[base + s] = cur[base + s];
                continue;
            }
            // Determine vertex's own lateral limb affinity to block L<->R bleed
            let hasL = 0, hasR = 0;
            for (const s of leftSet) hasL += cur[base + s];
            for (const s of rightSet) hasR += cur[base + s];

            const invN = 1 / nb.length;
            let sum = 0;
            for (let s = 0; s < nSlots; s++) {
                let avg = 0;
                for (let k = 0; k < nb.length; k++) {
                    avg += cur[nb[k] * nSlots + s];
                }
                avg *= invN;
                let v = cur[base + s] * (1 - a) + avg * a;
                // Prevent L/R limb cross-contamination at inner thighs
                if (hasL > 0.15 && rightSet.has(s)) v = 0;
                if (hasR > 0.15 && leftSet.has(s)) v = 0;
                next[base + s] = v;
                sum += v;
            }
            if (sum > 1e-8) {
                const invS = 1 / sum;
                for (let s = 0; s < nSlots; s++) next[base + s] *= invS;
            }
        }
        const tmp = cur;
        cur = next;
        next = tmp;
    }

    // Extra targeted silky smoothing exclusively on shoulder/axilla & hip/inguinal transition belts
    // so extreme 135° overhead arm elevation and deep squats deform as one continuous organic sheet!
    if (roles.chest >= 0 && (roles.upperArmL >= 0 || roles.upperArmR >= 0)) {
        const shMask = new Uint8Array(shoulderBoost);
        const hipMask = new Uint8Array(weldedCount);
        for (let wi = 0; wi < weldedCount; wi++) {
            const base = wi * nSlots;
            const isSh = cur[base + roles.chest] > 0.02 && (
                (roles.upperArmL >= 0 && cur[base + roles.upperArmL] > 0.02) ||
                (roles.upperArmR >= 0 && cur[base + roles.upperArmR] > 0.02)
            );
            const isHip = roles.pelvis >= 0 && cur[base + roles.pelvis] > 0.02 && (
                (roles.thighL >= 0 && cur[base + roles.thighL] > 0.02) ||
                (roles.thighR >= 0 && cur[base + roles.thighR] > 0.02)
            );
            if (isSh) shMask[wi] = 1;
            if (isHip) hipMask[wi] = 1;
        }
        // Expand belt 3 rings outward around shoulders/hips for smooth, crease-free transition without squeezing lateral deltoid
        for (let expand = 0; expand < 3; expand++) {
            const nxtSh = new Uint8Array(shMask);
            const nxtHip = new Uint8Array(hipMask);
            for (let wi = 0; wi < weldedCount; wi++) {
                const nb = adj[wi];
                if (shMask[wi]) {
                    for (let k = 0; k < nb.length; k++) nxtSh[nb[k]] = 1;
                }
                if (hipMask[wi]) {
                    for (let k = 0; k < nb.length; k++) nxtHip[nb[k]] = 1;
                }
            }
            shMask.set(nxtSh);
            hipMask.set(nxtHip);
        }
        for (let pass = 0; pass < 8; pass++) {
            next.set(cur);
            for (let wi = 0; wi < weldedCount; wi++) {
                const inSh = shMask[wi];
                const inHip = hipMask[wi];
                if (!inSh && !inHip) continue;
                const nb = adj[wi];
                if (!nb.length) continue;
                const base = wi * nSlots;
                if (roles.head >= 0 && cur[base + roles.head] > 0.50) continue;
                let hasL = 0, hasR = 0;
                for (const s of leftSet) hasL += cur[base + s];
                for (const s of rightSet) hasR += cur[base + s];
                const a = 0.50;
                const invN = 1 / nb.length;
                let sum = 0;
                for (let s = 0; s < nSlots; s++) {
                    let avg = 0;
                    for (let k = 0; k < nb.length; k++) avg += cur[nb[k] * nSlots + s];
                    let v = cur[base + s] * (1 - a) + (avg * invN) * a;
                    if (hasL > 0.12 && rightSet.has(s)) v = 0;
                    if (hasR > 0.12 && leftSet.has(s)) v = 0;
                    next[base + s] = v;
                    sum += v;
                }
                if (sum > 1e-8) {
                    const invS = 1 / sum;
                    for (let s = 0; s < nSlots; s++) next[base + s] *= invS;
                }
            }
            const tmp = cur;
            cur = next;
            next = tmp;
        }
    }

    // Compress each welded vertex back to top-4 bone influences & normalize
    const topIdx = new Uint8Array(weldedCount * 4);
    const topW = new Float32Array(weldedCount * 4);
    const candIdx = new Int32Array(4);
    const candW = new Float32Array(4);

    for (let wi = 0; wi < weldedCount; wi++) {
        const base = wi * nSlots;
        candIdx.fill(0);
        candW.fill(0);
        for (let s = 0; s < nSlots; s++) {
            const wv = cur[base + s];
            if (wv <= 1e-5) continue;
            // Insert into sorted top-4
            if (wv > candW[3]) {
                let pos = 3;
                while (pos > 0 && wv > candW[pos - 1]) {
                    candW[pos] = candW[pos - 1];
                    candIdx[pos] = candIdx[pos - 1];
                    pos--;
                }
                candW[pos] = wv;
                candIdx[pos] = s;
            }
        }
        const tot = candW[0] + candW[1] + candW[2] + candW[3];
        const invT = tot > 1e-8 ? 1 / tot : 1;
        for (let q = 0; q < 4; q++) {
            topIdx[4 * wi + q] = candIdx[q];
            topW[4 * wi + q] = tot > 1e-8 ? candW[q] * invT : (q === 0 ? 1 : 0);
        }
    }

    // Write back to unindexed arrays
    for (let i = 0; i < nVerts; i++) {
        const wi = v2w[i];
        for (let q = 0; q < 4; q++) {
            index[4 * i + q] = topIdx[4 * wi + q];
            weight[4 * i + q] = topW[4 * wi + q];
        }
    }

    // Measure post-compression max jump
    const postArr = new Float32Array(weldedCount * nSlots);
    for (let wi = 0; wi < weldedCount; wi++) {
        for (let q = 0; q < 4; q++) {
            postArr[wi * nSlots + topIdx[4 * wi + q]] += topW[4 * wi + q];
        }
    }
    const maxAdjacentJumpAfter = measureMaxJump(postArr);

    return { weld, iterations, maxAdjacentJumpBefore, maxAdjacentJumpAfter };
}

/**
 * Apply three-layer musculoskeletal + skeletal landmark + localized subcutaneous
 * adipose anatomical relief, recompute smooth welded normals, and bake subtle
 * anatomical ambient occlusion + warm microvascular hemoglobin color modulation.
 *
 * Works in body-normalized anatomical coordinates derived from the mesh's own
 * bounding box & midline (automatically handling yaw/translation if `at`/`yaw`
 * are passed). Watertight across all welded vertices — zero cracks or seams.
 */
export function applyAnatomicalRelief(positionsMm, normals, colors, look = {}, opts = {}) {
    const weld = opts.weld ?? weldMeshVertices(positionsMm, opts.epsMm ?? 0.15);
    const { nVerts, weldedCount, v2w, w2vLists, adj } = weld;

    // 1. Always heal UV-seam color discontinuities & normals first (even for children!)
    if (colors && colors.length === nVerts * 3) {
        healSeamColors(colors, weld);
    }

    const pediatric = Number(look.pediatric ?? opts.pediatric ?? 0);
    if (pediatric > 0.3) {
        recomputeWeldedNormals(positionsMm, normals, weld);
        return { weld, sculpted: false, reason: 'pediatric' };
    }

    const at = opts.at ?? [0, 0, 0];
    const yaw = opts.yaw ?? 0;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const atX = at[0] * 1000;
    const atY = at[1] * 1000;
    const atZ = at[2] * 1000;

    // Transform welded positions into body-local frame (mm): +X forward, +Y left, +Z up
    const localPos = new Float32Array(weldedCount * 3);
    let minZ = Infinity, maxZ = -Infinity;
    for (let wi = 0; wi < weldedCount; wi++) {
        const v0 = w2vLists[wi][0];
        const wx = positionsMm[3 * v0] - atX;
        const wy = positionsMm[3 * v0 + 1] - atY;
        const wz = positionsMm[3 * v0 + 2] - atZ;
        const lx = cs * wx + sn * wy;
        const ly = -sn * wx + cs * wy;
        const lz = wz;
        localPos[3 * wi] = lx;
        localPos[3 * wi + 1] = ly;
        localPos[3 * wi + 2] = lz;
        if (lz < minZ) minZ = lz;
        if (lz > maxZ) maxZ = lz;
    }

    const H = opts.bodyHeightMm ?? Math.max(400, maxZ - minZ);
    const invH = 1 / H;

    // Compute smooth welded normals in body-local frame so displacement follows exact surface outward normal
    const localNrm = new Float32Array(weldedCount * 3);
    recomputeWeldedNormals(positionsMm, normals, weld);
    for (let wi = 0; wi < weldedCount; wi++) {
        const v0 = w2vLists[wi][0];
        const nx = normals[3 * v0];
        const ny = normals[3 * v0 + 1];
        const nz = normals[3 * v0 + 2];
        localNrm[3 * wi] = cs * nx + sn * ny;
        localNrm[3 * wi + 1] = -sn * nx + cs * ny;
        localNrm[3 * wi + 2] = nz;
    }

    // Estimate torso center X & midline Y from mid-torso vertices (z in [0.55, 0.78], |y| < 0.08*H)
    let torsoCx = 0, torsoCy = 0, torsoCnt = 0;
    let chestFrontX = -Infinity, chestBackX = Infinity;
    for (let wi = 0; wi < weldedCount; wi++) {
        const lx = localPos[3 * wi];
        const ly = localPos[3 * wi + 1];
        const zn = (localPos[3 * wi + 2] - minZ) * invH;
        if (zn > 0.56 && zn < 0.79 && Math.abs(ly) < 0.08 * H) {
            torsoCx += lx;
            torsoCy += ly;
            torsoCnt++;
            if (zn > 0.68 && zn < 0.77) {
                if (lx > chestFrontX) chestFrontX = lx;
                if (lx < chestBackX) chestBackX = lx;
            }
        }
    }
    if (torsoCnt > 0) {
        torsoCx /= torsoCnt;
        torsoCy /= torsoCnt;
    }
    const torsoDepth = Math.max(0.08 * H, chestFrontX - chestBackX);

    // Optional bone-slot identification to cleanly distinguish arms, hands, feet, legs, head, torso
    const slots = opts.slots ?? [];
    const index = opts.index;
    const weight = opts.weight;
    const roles = classifyBoneSlots(slots);
    const armSlotSet = new Set([roles.upperArmL, roles.upperArmR, roles.forearmL, roles.forearmR, roles.handL, roles.handR].filter(x => x >= 0));
    const handSlotSet = new Set([roles.handL, roles.handR].filter(x => x >= 0));
    const headSlotSet = new Set([roles.head].filter(x => x >= 0));
    const legSlotSet = new Set([roles.thighL, roles.thighR, roles.shinL, roles.shinR, roles.footL, roles.footR].filter(x => x >= 0));
    const shinSlotSet = new Set([roles.shinL, roles.shinR].filter(x => x >= 0));
    const footSlotSet = new Set([roles.footL, roles.footR].filter(x => x >= 0));

    const getGroupWeight = (wi, set) => {
        if (!index || !weight || !set.size) return -1;
        const v0 = w2vLists[wi][0];
        let s = 0;
        for (let q = 0; q < 4; q++) {
            if (set.has(index[4 * v0 + q])) s += weight[4 * v0 + q];
        }
        return s;
    };

    // Resolve full 6-layer ParametricAnatomySpec & TissueMap (supports both explicit `look.anatomy`
    // presets like `athletic_male` / `gluteofemoral_adipose_female` / `visceral_older_male` AND
    // backward-compatible legacy `look` scalars!)
    const anatomySpec = opts.anatomySpec ?? resolveAnatomySpecFromLook(look);
    const hasExplicitAnatomy = Boolean(look && look.anatomy !== undefined && look.anatomy !== null);
    const tissueMap = buildSixLayerTissueMap(positionsMm, normals, slots, index, weight, anatomySpec, {
        at,
        yaw,
        weld,
        bodyHeightMm: H,
    });
    const { skeletal, musclePcsa, adiposeDepots, tissue } = anatomySpec;

    // Derive coherent anatomical visibility curves directly from `anatomySpec`
    const isFem = (String(look.body ?? '').toLowerCase() === 'feminine' || anatomySpec.preset.includes('female')) ? 1 : 0;
    const masc = 1 - isFem;
    const meanPcsa = 0.24 * musclePcsa.upperTorso + 0.20 * musclePcsa.core + 0.16 * musclePcsa.arms
        + 0.18 * musclePcsa.gluteHip + 0.22 * musclePcsa.legs;
    const meanFatDepot = (
        adiposeDepots.visceral + adiposeDepots.subcutAbdomen + adiposeDepots.flanks
        + adiposeDepots.gluteofemoral + adiposeDepots.upperBack + adiposeDepots.breast + adiposeDepots.limbs
    ) / 7.0;
    const fatFactor = clamp((meanFatDepot - 0.14) / 0.86, 0, 1);
    const muscleNorm = clamp((meanPcsa - 0.65) / 0.85, 0, 1);
    const muscleDef = clamp(muscleNorm * (1 - 0.56 * Math.max(0, fatFactor - 0.12)), 0.08, 1.05);
    const skeletalVis = clamp(1.08 - 0.50 * fatFactor, 0.42, 1.08);
    const ageNorm = clamp((tissue.ageYears - 20) / 70, 0, 1);
    const droopScale = (0.55 + 0.65 * (1 - tissue.skinElasticity)) * (0.85 + 0.40 * ageNorm);
    const stScale = H / 1780;

    // Measure actual limb lateral centers & foot/hand bounds from mesh so landmarks hit exact vertices
    const legCenterY = tissueMap.legCenterYNorm;
    let footMaxX = -Infinity, footMinX = Infinity, footMinY = Infinity, footMaxY = -Infinity;
    for (let wi = 0; wi < weldedCount; wi++) {
        const fw = getGroupWeight(wi, footSlotSet);
        const zn = (localPos[3 * wi + 2] - minZ) * invH;
        if ((fw >= 0 ? fw > 0.5 : zn < 0.055)) {
            const lx = localPos[3 * wi];
            const ayMm = Math.abs(localPos[3 * wi + 1] - torsoCy);
            if (lx > footMaxX) footMaxX = lx;
            if (lx < footMinX) footMinX = lx;
            if (ayMm < footMinY) footMinY = ayMm;
            if (ayMm > footMaxY) footMaxY = ayMm;
        }
    }
    if (!Number.isFinite(footMaxX)) { footMaxX = 210 * stScale; footMinX = -45 * stScale; footMinY = 90 * stScale; footMaxY = 195 * stScale; }
    const footLenMm = Math.max(120, footMaxX - footMinX);
    const footWidthMm = Math.max(55, footMaxY - footMinY);

    // Skeletal frame geometric deltas relative to NHANES median (applied cleanly when explicit anatomy or notable deviation)
    const skelGain = hasExplicitAnatomy ? 1.0 : 0.45;
    const shWidthDelta = (skeletal.shoulderBreadthRatio / 0.242 - 1.0) * skelGain;
    const ribWidthDelta = (skeletal.ribcageWidthRatio / 0.172 - 1.0) * skelGain;
    const ribDepthDelta = (skeletal.ribcageDepthRatio / 0.128 - 1.0) * skelGain;
    const pelvWidthDelta = (skeletal.pelvicBreadthRatio / 0.168 - 1.0) * skelGain;
    const kyphDelta = (skeletal.kyphosisRad - 0.42) * skelGain; // + = more hunched thoracic back (e.g. age 63)
    const lordDelta = (skeletal.lordosisRad - 0.58) * skelGain; // + = deeper lumbar lordotic arch
    const archHeightMm = clamp((skeletal.footArchHeight - 0.022) * 1000, -10, 18);
    // Subtle universal finger proportion refinement (~6.5% trim on elongated distal phalanges)
    const handTrimFrac = clamp(0.065 + (0.108 - skeletal.handLengthRatio) * 1.4, 0.02, 0.12);

    // Per-welded-vertex scalar normal displacement, skeletal XYZ shift, gravity sag, AO, blush, and nail mask
    const dispMm = new Float32Array(weldedCount);
    const skelDx = new Float32Array(weldedCount);
    const skelDy = new Float32Array(weldedCount);
    const skelDz = new Float32Array(weldedCount);
    const sagMm = new Float32Array(weldedCount);
    const aoField = new Float32Array(weldedCount);
    const blushField = new Float32Array(weldedCount);
    const nailMaskWelded = new Float32Array(weldedCount);

    const wBoneArr = tissueMap.layers.bone;
    const wTendArr = tissueMap.layers.tendon;
    const wAdipArr = tissueMap.layers.adipose;
    const paramOffArr = tissueMap.parametricOffsetMm;
    const depotW = tissueMap.adiposeDepotWeights;

    for (let wi = 0; wi < weldedCount; wi++) {
        const lx = localPos[3 * wi];
        const ly = localPos[3 * wi + 1] - torsoCy;
        const lz = localPos[3 * wi + 2];
        const zn = (lz - minZ) * invH;
        const ay = Math.abs(ly) * invH;
        const sideSign = ly >= 0 ? 1 : -1;
        const xn = (lx - torsoCx) / (0.5 * torsoDepth);
        const nx = localNrm[3 * wi];
        const ny = localNrm[3 * wi + 1];
        const nz = localNrm[3 * wi + 2];

        const armW = getGroupWeight(wi, armSlotSet);
        const handW = getGroupWeight(wi, handSlotSet);
        const headW = getGroupWeight(wi, headSlotSet);
        const legW = getGroupWeight(wi, legSlotSet);
        const shinW = getGroupWeight(wi, shinSlotSet);
        const footW = getGroupWeight(wi, footSlotSet);

        const isArm = armW >= 0 ? smoothstep(0.35, 0.75, armW) : smoothstep(0.095, 0.125, ay) * smoothstep(0.79, 0.74, zn);
        const isHand = handW >= 0 ? smoothstep(0.35, 0.75, handW) : isArm * smoothstep(0.515, 0.490, zn);
        const isTorso = (1 - isArm) * smoothstep(0.46, 0.51, zn) * smoothstep(0.87, 0.83, zn);
        const isHead = headW >= 0 ? smoothstep(0.45, 0.85, headW) : smoothstep(0.86, 0.89, zn);
        const isLeg = legW >= 0 ? smoothstep(0.25, 0.65, legW) : smoothstep(0.54, 0.49, zn);
        const isShin = shinW >= 0 ? smoothstep(0.30, 0.70, shinW) : isLeg * smoothstep(0.295, 0.255, zn) * smoothstep(0.042, 0.068, zn);
        const isFoot = footW >= 0 ? smoothstep(0.35, 0.75, footW) : isLeg * smoothstep(0.058, 0.040, zn);

        const frontMask = smoothstep(-0.12, 0.35, nx);
        const backMask = smoothstep(0.12, -0.35, nx);
        const latMask = smoothstep(0.32, 0.82, Math.abs(ny));
        const upMask = smoothstep(0.10, 0.65, nz);
        const downMask = smoothstep(-0.10, -0.65, nz);

        let d = 0;
        let sag = 0;
        let ao = 0;
        let blush = 0;
        let sdx = 0, sdy = 0, sdz = 0;

        // =====================================================================
        // LAYER 0: ORTHOGONAL SKELETAL FRAME PROPORTIONS & SPINAL S-CURVE
        // =====================================================================
        // Shoulder & ribcage & pelvic skeletal breadth (orthogonal across presets!)
        if (zn > 0.44 && zn < 0.86) {
            const shBand = gauss(zn, 0.795, 0.048);
            const ribBand = gauss(zn, 0.710, 0.072) * (1 - isArm);
            const pelvBand = gauss(zn, 0.520, 0.055) * (1 - isArm);
            sdy += ly * (shWidthDelta * 0.52 * shBand + ribWidthDelta * 0.45 * ribBand + pelvWidthDelta * 0.58 * pelvBand);
            sdx += (lx - torsoCx) * (ribDepthDelta * 0.42 * ribBand);
        }
        // Authentic sagittal spinal S-curve: thoracic kyphosis (upper back convex posterior)
        // + lumbar lordosis (lower back concave anterior) + age-kyphotic forward neck/head shift!
        if (zn > 0.50 && zn < 0.99 && isArm < 0.85) {
            const thorEnv = gauss(zn, 0.755, 0.062) * (1 - isArm * 0.6);
            const lumbEnv = gauss(zn, 0.595, 0.052) * (1 - isArm * 0.8);
            const neckFwdEnv = smoothstep(0.795, 0.865, zn);
            // Baseline subtle S-curve enhancement + parametric kyphosis/lordosis shift
            sdx += (-34.0 * kyphDelta * thorEnv + 24.0 * lordDelta * lumbEnv + 46.0 * kyphDelta * neckFwdEnv) * stScale;
            // Subtle kyphotic anterior chest tuck & slight height drop at high age kyphosis
            sdz -= Math.max(0, kyphDelta) * 14.0 * neckFwdEnv * stScale;
        }

        // =====================================================================
        // LAYER 1: CRISP PALPABLE SKELETAL LANDMARKS (protected from over-smoothing!)
        // =====================================================================

        // 1A. Neck & Clavicular Complex: S-curved clavicles, suprasternal notch, supraclavicular fossa, sharp acromial shelf
        if (zn > 0.758 && zn < 0.865 && isHead < 0.5) {
            const clavSpan = smoothstep(0.006, 0.019, ay) * smoothstep(0.118, 0.090, ay);
            const ayT = clamp((ay - 0.010) / 0.090, 0, 1);
            const clavZ = 0.799 + 0.016 * ayT + 0.0040 * Math.sin(ayT * Math.PI);
            const clavBand = gauss(zn, clavZ, 0.0070);
            const clavFront = smoothstep(-0.08, 0.28, nx + 0.38 * Math.max(0, nz));
            const clavRidge = clavSpan * clavBand * clavFront;
            d += 5.8 * skeletalVis * clavRidge;
            ao += 0.042 * skeletalVis * clavRidge;
            blush += 0.16 * clavRidge;

            const supraHollow = clavSpan * gauss(zn, clavZ + 0.016, 0.0092) * smoothstep(-0.15, 0.35, nx + 0.52 * Math.max(0, nz));
            d -= 4.5 * skeletalVis * supraHollow;
            ao -= 0.155 * skeletalVis * supraHollow;

            const subHollow = smoothstep(0.018, 0.044, ay) * smoothstep(0.100, 0.072, ay) * gauss(zn, clavZ - 0.013, 0.0078) * frontMask;
            d -= 3.1 * skeletalVis * subHollow;
            ao -= 0.105 * skeletalVis * subHollow;

            const notch = gauss(ay, 0, 0.0115) * gauss(zn, 0.802, 0.0078) * frontMask;
            d -= 5.0 * skeletalVis * notch;
            ao -= 0.165 * skeletalVis * notch;

            // Sharp acromial shelf & acromioclavicular step at lateral shoulder peak!
            const acromion = gauss(ay, 0.104, 0.012) * gauss(zn, 0.816, 0.0085) * smoothstep(-0.05, 0.55, nz + 0.32 * Math.abs(ny));
            const subAcromionStep = gauss(ay, 0.112, 0.012) * gauss(zn, 0.804, 0.0070) * latMask;
            d += 3.8 * skeletalVis * acromion - 1.4 * skeletalVis * subAcromionStep;
            ao += 0.036 * skeletalVis * acromion - 0.060 * skeletalVis * subAcromionStep;
        }

        // 1B. Sternum, Angular Lower Costal Arch & Lateral Ribcage
        if (isTorso > 0.05 && zn > 0.600 && zn < 0.804) {
            const sternalFurrow = isTorso * frontMask * gauss(ay, 0, 0.0105) * smoothstep(0.702, 0.730, zn) * smoothstep(0.798, 0.774, zn);
            d -= (3.3 * masc + 1.3 * isFem) * (0.55 + 0.45 * muscleDef) * sternalFurrow;
            ao -= (0.115 * masc + 0.05 * isFem) * sternalFurrow;

            // Inverted-V costal margin emerging directly from lower ribcage geometry
            const ribT = clamp(ay / 0.075, 0, 1);
            const costalZ = 0.694 - 0.062 * Math.pow(ribT, 1.28);
            const costalSpan = isTorso * smoothstep(0.005, 0.018, ay) * smoothstep(0.094, 0.068, ay) * smoothstep(-0.08, 0.42, nx + 0.45 * Math.abs(ny));
            const costalRidge = costalSpan * gauss(zn, costalZ, 0.0082);
            const costalUnder = costalSpan * gauss(zn, costalZ - 0.014, 0.0090);
            const ribVis = skeletalVis * (0.60 + 0.55 * (1 - fatFactor));
            d += 4.3 * ribVis * costalRidge - 3.3 * ribVis * costalUnder;
            ao += 0.030 * ribVis * costalRidge - 0.120 * ribVis * costalUnder;

            const epiHollow = isTorso * frontMask * gauss(ay, 0, 0.015) * gauss(zn, 0.684, 0.012);
            d -= 2.7 * ribVis * epiHollow;
            ao -= 0.095 * ribVis * epiHollow;

            // Subtle lateral rib undulations (ribs 6..9)
            const latRibZone = isTorso * smoothstep(0.044, 0.060, ay) * smoothstep(0.098, 0.076, ay)
                * smoothstep(0.628, 0.650, zn) * smoothstep(0.728, 0.705, zn)
                * smoothstep(-0.15, 0.50, Math.abs(ny) + 0.45 * Math.max(0, nx));
            const ribWave = Math.sin((zn - 0.640 + 0.14 * ay) * 245);
            d += 2.2 * ribVis * (0.45 + 0.55 * muscleDef) * latRibZone * ribWave;
            ao -= 0.055 * ribVis * latRibZone * Math.max(0, -ribWave);
        }

        // 1C. Posterior Back: Deep Spinous Furrow, Sharp Scapular Spine / Medial Border / Inferior Angle, C7, PSIS
        if (isTorso > 0.05 && backMask > 0.02 && zn > 0.515 && zn < 0.838) {
            const spineSpan = smoothstep(0.525, 0.560, zn) * smoothstep(0.835, 0.795, zn);
            const spineFurrow = isTorso * backMask * spineSpan * gauss(ay, 0, 0.0125);
            const spineDepth = 5.8 * (0.55 + 0.45 * muscleDef) * (1 - 0.30 * fatFactor);
            d -= spineDepth * spineFurrow;
            ao -= 0.165 * (0.65 + 0.35 * muscleDef) * spineFurrow;

            const c7 = isTorso * backMask * gauss(ay, 0, 0.010) * gauss(zn, 0.818, 0.008);
            d += 3.4 * skeletalVis * c7;
            ao += 0.028 * skeletalVis * c7;

            // Crisp Scapular Spine, Medial Border, and Inferior Angle
            const scapT = clamp((ay - 0.026) / 0.064, 0, 1);
            const scapSpineZ = 0.752 + 0.038 * scapT;
            const scapSpan = isTorso * backMask * smoothstep(0.022, 0.033, ay) * smoothstep(0.100, 0.080, ay);
            const scapSpine = scapSpan * gauss(zn, scapSpineZ, 0.0076);
            const scapInferiorAngle = isTorso * backMask * gauss(ay, 0.049, 0.013) * gauss(zn, 0.710, 0.012);
            const scapMedialBorder = isTorso * backMask * gauss(ay, 0.033 + 0.015 * smoothstep(0.768, 0.706, zn), 0.0076)
                * smoothstep(0.702, 0.722, zn) * smoothstep(0.788, 0.764, zn);
            d += 5.0 * skeletalVis * scapSpine + 3.8 * skeletalVis * scapMedialBorder + 3.4 * skeletalVis * scapInferiorAngle;
            ao += 0.038 * skeletalVis * scapSpine + 0.024 * skeletalVis * scapMedialBorder;

            const scapHollow = scapSpan * gauss(zn, scapSpineZ - 0.018, 0.012);
            const scapMedGroove = isTorso * backMask * gauss(ay, 0.021, 0.0080) * smoothstep(0.712, 0.738, zn) * smoothstep(0.786, 0.760, zn);
            const scapInfHollow = isTorso * backMask * gauss(ay, 0.052, 0.016) * gauss(zn, 0.695, 0.009);
            d -= 2.2 * skeletalVis * scapHollow + 2.0 * skeletalVis * scapMedGroove + 1.8 * skeletalVis * scapInfHollow;
            ao -= 0.095 * skeletalVis * scapHollow + 0.075 * skeletalVis * scapMedGroove + 0.075 * skeletalVis * scapInfHollow;

            const psis = isTorso * backMask * gauss(ay, 0.026, 0.0095) * gauss(zn, 0.552, 0.0105);
            d -= 3.9 * (0.65 + 0.35 * skeletalVis) * psis;
            ao -= 0.135 * psis;
        }

        // 1D. Pelvis: Crisp Iliac Crest Rim, ASIS Prominence, Inguinal Ligament Furrow & Proximal Thigh Origin Separation
        if (zn > 0.465 && zn < 0.625 && isArm < 0.5) {
            const crestZ = 0.580 - 0.020 * smoothstep(-0.2, 0.7, xn);
            const iliacCrest = (1 - isArm) * gauss(zn, crestZ, 0.0092) * smoothstep(0.048, 0.066, ay) * smoothstep(0.112, 0.084, ay)
                * smoothstep(-0.25, 0.45, Math.abs(ny) + 0.45 * Math.max(0, nx));
            const underCrest = (1 - isArm) * gauss(zn, crestZ - 0.014, 0.0085) * smoothstep(0.052, 0.070, ay) * smoothstep(0.112, 0.084, ay) * latMask;
            const asis = (1 - isArm) * frontMask * gauss(ay, 0.063, 0.011) * gauss(zn, 0.562, 0.010);
            d += 4.5 * skeletalVis * iliacCrest + 4.8 * skeletalVis * asis - 1.8 * skeletalVis * underCrest;
            ao += 0.036 * skeletalVis * asis + 0.024 * skeletalVis * iliacCrest - 0.065 * skeletalVis * underCrest;

            // Inguinal ligament furrow sweeping from ASIS to pubis
            const ingT = clamp((ay - 0.016) / 0.052, 0, 1);
            const ingZ = 0.506 + 0.054 * ingT;
            const ingMask = (1 - isArm) * frontMask * smoothstep(0.014, 0.024, ay) * smoothstep(0.078, 0.060, ay);
            const ingFurrow = ingMask * gauss(zn, ingZ, 0.0082);
            const ingStrength = (0.58 + 0.65 * muscleDef) * (0.58 + 0.42 * masc) * (1 - 0.48 * fatFactor);
            d -= 4.3 * ingStrength * ingFurrow;
            ao -= 0.140 * (0.55 + 0.45 * ingStrength) * ingFurrow;

            // Proximal TFL / Sartorius / Rectus Femoris origin triangle directly below ASIS
            const relLegY = ay - legCenterY;
            const tflBelly = (1 - isArm) * smoothstep(0.058, 0.076, ay) * gauss(zn, 0.520, 0.022) * smoothstep(-0.1, 0.55, nx + 0.6 * Math.abs(ny));
            const sartGroove = (1 - isArm) * frontMask * gauss(relLegY - 0.016 * (zn - 0.470) / 0.085, 0.004, 0.0060)
                * smoothstep(0.468, 0.488, zn) * smoothstep(0.555, 0.530, zn);
            d += 2.6 * muscleDef * tflBelly - 1.8 * muscleDef * (1 - 0.4 * fatFactor) * sartGroove;
            ao -= 0.072 * muscleDef * sartGroove;
        }

        // 1E. Knees, Femoral Condyles, Patellar Tendon, Tibial Tuberosity & Sharp Anterior Tibial Crest, Malleoli
        if (isLeg > 0.2 && zn > 0.025 && zn < 0.345) {
            const relLegY = ay - legCenterY;
            // Crisp patella shield
            const patella = isLeg * frontMask * gauss(relLegY, 0.0, 0.014) * gauss(zn, 0.286, 0.0115);
            // Distinct medial & lateral femoral condyles flanking patella
            const medCondyle = isLeg * gauss(relLegY, -0.025, 0.009) * gauss(zn, 0.292, 0.011) * smoothstep(-0.2, 0.55, Math.abs(ny) + 0.35 * nx);
            const latCondyle = isLeg * gauss(relLegY, 0.026, 0.009) * gauss(zn, 0.292, 0.011) * smoothstep(-0.2, 0.55, Math.abs(ny) + 0.35 * nx);
            // Taut patellar tendon cord descending from inferior patella to tibial tuberosity
            const patTendon = isLeg * frontMask * gauss(relLegY, 0.0, 0.0075) * smoothstep(0.246, 0.256, zn) * smoothstep(0.280, 0.270, zn);
            const patPara = isLeg * frontMask * gauss(Math.abs(relLegY), 0.014, 0.0055) * gauss(zn, 0.262, 0.011);
            const tibTub = isLeg * frontMask * gauss(relLegY, 0.0, 0.0095) * gauss(zn, 0.246, 0.0085);
            // Sharp anterior tibial crest (shinbone edge!) running down front-medial shin
            const tibCrest = isLeg * frontMask * gauss(relLegY, -0.004, 0.0068) * smoothstep(0.078, 0.105, zn) * smoothstep(0.242, 0.218, zn);
            const popCrease = isLeg * backMask * gauss(relLegY, 0.0, 0.022) * gauss(zn, 0.280, 0.010);

            d += 3.2 * skeletalVis * patella
                + 2.6 * skeletalVis * (medCondyle + latCondyle)
                + 2.4 * skeletalVis * patTendon - 1.9 * skeletalVis * patPara
                + 2.5 * skeletalVis * tibTub
                + 2.2 * skeletalVis * tibCrest
                - 2.4 * popCrease;
            ao += 0.032 * skeletalVis * (patella + 0.7 * tibCrest) - 0.095 * popCrease - 0.070 * skeletalVis * patPara;
            blush += 0.14 * patella;

            // Crisp medial & lateral ankle malleoli (medial slightly higher at zn=0.056, lateral slightly lower at zn=0.048!)
            const medMall = isLeg * gauss(relLegY, -0.022, 0.009) * gauss(zn, 0.056, 0.0085) * smoothstep(-0.1, 0.65, -ny * sideSign);
            const latMall = isLeg * gauss(relLegY, 0.023, 0.009) * gauss(zn, 0.048, 0.0085) * smoothstep(-0.1, 0.65, ny * sideSign);
            const preMallHollow = isLeg * gauss(zn, 0.052, 0.010) * gauss(Math.abs(relLegY), 0.016, 0.007) * frontMask;
            d += 3.6 * skeletalVis * (medMall + latMall) - 1.4 * skeletalVis * preMallHollow;
            ao += 0.030 * skeletalVis * (medMall + latMall) - 0.065 * preMallHollow;
        }

        // =====================================================================
        // LAYER 2: SHARP 11-REGION MUSCULOSKELETAL & TENDON RELIEF
        // =====================================================================

        // 2A. Neck: Crisp V-shaped SCM Sternal & Clavicular Tendons + Upper Trapezius Slope
        if (zn > 0.796 && zn < 0.896 && isArm < 0.4) {
            const scmT = clamp((zn - 0.806) / 0.070, 0, 1);
            const scmY = 0.009 + 0.027 * scmT;
            const scmStern = gauss(ay, scmY, 0.0052) * smoothstep(0.802, 0.816, zn) * smoothstep(0.888, 0.864, zn)
                * smoothstep(-0.08, 0.45, nx + 0.45 * Math.abs(ny));
            // Subtle clavicular head of SCM flanking laterally near base of neck
            const scmClav = gauss(ay, scmY + 0.011, 0.0052) * smoothstep(0.806, 0.816, zn) * smoothstep(0.850, 0.832, zn)
                * smoothstep(-0.1, 0.45, nx + 0.55 * Math.abs(ny));
            const scmGroove = gauss(ay, scmY + 0.007, 0.0045) * gauss(zn, 0.822, 0.012) * frontMask;
            d += (2.8 * scmStern + 1.5 * scmClav - 1.3 * scmGroove) * (0.50 + 0.50 * muscleDef) * skeletalVis;
            ao -= 0.075 * skeletalVis * scmGroove;

            const trap = smoothstep(0.022, 0.046, ay) * smoothstep(0.098, 0.072, ay)
                * gauss(zn, 0.840 - 0.25 * ay, 0.015) * smoothstep(-0.3, 0.55, nz - 0.35 * nx);
            d += (4.0 * masc + 1.5 * isFem) * muscleDef * trap;
        }

        // 2B. Shoulders: 3-Head Deltoid Separation + Deltopectoral Groove + Crisp Deltoid V-Insertion Groove!
        if (zn > 0.718 && zn < 0.845 && ay > 0.065) {
            const deltCap = gauss(zn, 0.792, 0.024) * smoothstep(0.078, 0.104, ay) * smoothstep(0.150, 0.118, ay);
            // Distinct 3-head deltoid lobes (anterior, lateral, posterior) separated by inter-head seams
            const ang = Math.atan2(nx, Math.abs(ny)); // 0 = lateral, +pi/2 = anterior, -pi/2 = posterior
            const antHead = gauss(ang, 0.92, 0.42);
            const midHead = gauss(ang, 0.0, 0.40);
            const postHead = gauss(ang, -0.92, 0.42);
            const headSeamAnt = gauss(ang, 0.48, 0.14);
            const headSeamPost = gauss(ang, -0.48, 0.14);
            const deltShape = 0.58 + 0.52 * (0.95 * antHead + 1.05 * midHead + 0.85 * postHead) - 0.28 * (headSeamAnt + headSeamPost);
            d += (5.2 * masc + 2.2 * isFem) * muscleDef * deltCap * deltShape;
            ao -= 0.055 * muscleDef * deltCap * (headSeamAnt + headSeamPost);
            blush += 0.08 * deltCap;

            // Crisp deltopectoral groove separating anterior deltoid from pectoralis major
            const dpT = clamp((zn - 0.750) / 0.058, 0, 1);
            const dpY = 0.086 - 0.014 * dpT;
            const dpGroove = frontMask * gauss(ay, dpY, 0.0072) * smoothstep(0.746, 0.764, zn) * smoothstep(0.816, 0.798, zn);
            d -= (3.3 * masc + 1.4 * isFem) * (0.48 + 0.52 * muscleDef) * dpGroove;
            ao -= (0.115 * masc + 0.055 * isFem) * dpGroove;

            // Crisp deltoid tuberosity V-insertion groove cleanly separating deltoid from biceps & triceps (NO sausage arm!)
            const vInsZ = 0.744 + 0.016 * Math.abs(nx); // lowest at lateral tuberosity, rises anteriorly & posteriorly
            const deltInsertGroove = isArm * gauss(zn, vInsZ, 0.0075) * smoothstep(0.088, 0.110, ay);
            d -= (2.8 * masc + 1.1 * isFem) * (0.45 + 0.55 * muscleDef) * deltInsertGroove;
            ao -= (0.095 * masc + 0.04 * isFem) * deltInsertGroove;
        }

        // 2C. Chest: Flatter, Angular Pectoralis Major (Clavicular vs Sternal Split + Sharp Lower Rib Margin, NOT a round dome!)
        if (isTorso > 0.05 && frontMask > 0.05 && zn > 0.692 && zn < 0.805) {
            const pecSpan = isTorso * frontMask * smoothstep(0.008, 0.022, ay) * smoothstep(0.092, 0.070, ay);
            // Angular inferior border sweeping laterally & up into anterior axillary fold
            const insertion = smoothstep(0.016, 0.094, ay);
            const pecCurveZ = 0.712 + 0.041 * insertion;
            const pecSternal = pecSpan * smoothstep(pecCurveZ - 0.006, pecCurveZ + 0.012, zn) * smoothstep(0.778, 0.758, zn);
            const pecClav = pecSpan * gauss(zn, 0.788 - .023 * insertion, 0.010);
            const pecSplit = pecSpan * gauss(zn, 0.770 - .009 * insertion, 0.0045);
            const pecLowerEdge = pecSpan * gauss(zn, pecCurveZ - 0.005, 0.0068);
            if (masc > 0.5) {
                // Flatter, angular sculpted plate (slight central flatten + crisp inferior shelf, never ballooned!)
                const plateFlat = 0.78 + 0.22 * smoothstep(0.020, 0.068, ay);
                d += (2.2 * pecSternal * plateFlat + 2.0 * pecClav - .7 * pecSplit) * muscleDef
                    - 2.8 * (0.55 + 0.45 * muscleDef) * pecLowerEdge;
                ao -= 0.105 * (0.50 + 0.50 * muscleDef) * pecLowerEdge + 0.042 * muscleDef * pecSplit;
            } else {
                const upperPec = pecSpan * gauss(zn, 0.780, 0.014);
                d += 1.6 * muscleDef * upperPec;
                // Crisp inframammary crease scaled by breast adipose depot
                const infraFold = pecSpan * gauss(zn, 0.698 - 0.010 * adiposeDepots.breast, 0.008);
                d -= (1.5 + 2.4 * adiposeDepots.breast) * infraFold;
                ao -= (0.06 + 0.08 * adiposeDepots.breast) * infraFold;
            }
            blush += 0.05 * pecSternal;
        }

        // 2D. Abdomen: Deeper Linea Semilunaris, External Oblique Shelf, Organic Rectus Sheath (no stamped blocks!)
        if (isTorso > 0.05 && zn > 0.520 && zn < 0.715) {
            const abVertSpan = smoothstep(0.532, 0.562, zn) * smoothstep(0.708, 0.680, zn);
            const abDef = muscleDef * (0.95 * masc + 0.50 * isFem) * clamp(1.15 - 0.75 * adiposeDepots.subcutAbdomen, 0.12, 1.15);

            const lineaAlba = isTorso * frontMask * abVertSpan * gauss(ay, 0, 0.0085);
            d -= (2.8 * abDef + 0.7 * skeletalVis) * lineaAlba;
            ao -= (0.100 * abDef + 0.028) * lineaAlba;

            // Deeper organic linea semilunaris framing the lateral rectus sheath
            const semiY = 0.040 + 0.005 * Math.sin(((zn - 0.55) / 0.14) * Math.PI);
            const lineaSemi = isTorso * frontMask * abVertSpan * gauss(ay, semiY, 0.0080);
            d -= 3.4 * abDef * lineaSemi;
            ao -= 0.110 * abDef * lineaSemi;

            // Subtle, organic rectus abdominis column & soft tendinous intersections (emerging from fascia, not stamped!)
            const rectusLat = isTorso * frontMask * smoothstep(0.006, 0.015, ay) * smoothstep(semiY + 0.003, semiY - 0.009, ay);
            const rectusSheet = rectusLat * abVertSpan;
            const tend1 = rectusLat * gauss(zn, 0.660, 0.0055);
            const tend2 = rectusLat * gauss(zn, 0.620, 0.0058);
            const tend3 = rectusLat * gauss(zn, 0.580, 0.0062);
            const inscriptions = tend1 + tend2 + 0.75 * tend3;
            d += 2.3 * abDef * rectusSheet - 1.5 * abDef * inscriptions;
            ao -= 0.055 * abDef * inscriptions;

            // Prominent External Oblique iliac shelf directly superior to iliac crest
            const obShelf = isTorso * smoothstep(0.045, 0.060, ay) * smoothstep(0.098, 0.076, ay)
                * smoothstep(0.568, 0.590, zn) * smoothstep(0.654, 0.626, zn)
                * smoothstep(-0.18, 0.48, nx + 0.68 * Math.abs(ny));
            d += 4.0 * abDef * obShelf;

            // Serratus anterior digitations interlocking with external obliques along lateral ribs
            const serrZone = isTorso * smoothstep(0.052, 0.068, ay) * smoothstep(0.096, 0.078, ay)
                * smoothstep(0.655, 0.675, zn) * smoothstep(0.735, 0.712, zn)
                * smoothstep(-0.1, 0.55, Math.abs(ny) + 0.35 * Math.max(0, nx));
            const serrDigits = Math.sin((zn * 210) + ay * 95);
            d += 1.7 * abDef * serrZone * Math.max(0, serrDigits);
            ao -= 0.048 * abDef * serrZone * Math.max(0, -serrDigits);
        }

        // 2E. Back Musculature: Distinct Erector Spinae Columns vs Sweeping Latissimus Dorsi Border
        if (isTorso > 0.05 && backMask > 0.04 && zn > 0.54 && zn < 0.81) {
            const erector = isTorso * backMask * gauss(ay, 0.025, 0.013)
                * smoothstep(0.548, 0.580, zn) * smoothstep(0.738, 0.695, zn);
            const erectorLatGroove = isTorso * backMask * gauss(ay, 0.042, 0.0075)
                * smoothstep(0.558, 0.590, zn) * smoothstep(0.695, 0.660, zn);
            d += (5.8 * masc + 2.6 * isFem) * muscleDef * erector - 1.9 * muscleDef * erectorLatGroove;
            ao -= 0.065 * muscleDef * erectorLatGroove;

            const latT = clamp((zn - 0.620) / 0.140, 0, 1);
            const latY = 0.048 + 0.036 * latT;
            const latDorsi = isTorso * smoothstep(-0.15, 0.55, -nx + 0.55 * Math.abs(ny))
                * gauss(ay, latY, 0.022) * smoothstep(0.612, 0.648, zn) * smoothstep(0.778, 0.742, zn);
            d += (6.4 * masc + 2.2 * isFem) * muscleDef * latDorsi;

            const midTrap = isTorso * backMask * smoothstep(0.012, 0.028, ay) * smoothstep(0.055, 0.036, ay)
                * gauss(zn, 0.755, 0.034);
            d += (3.8 * masc + 1.4 * isFem) * muscleDef * midTrap;
        }

        // 2F. Glutes: Distinct Gluteus Maximus vs Gluteus Medius Upper-Lateral Shelf + Trochanteric Hollow + Crisp Gluteal Fold
        if (zn > 0.445 && zn < 0.575 && isArm < 0.4) {
            const gMax = backMask * gauss(ay, 0.046, 0.028) * gauss(zn, 0.498, 0.028);
            const gMedShelf = smoothstep(-0.20, 0.65, Math.abs(ny) - 0.25 * nx) * smoothstep(0.056, 0.078, ay) * gauss(zn, 0.542, 0.018);
            const gMaxMedGroove = smoothstep(-0.15, 0.55, Math.abs(ny) - 0.35 * nx) * gauss(ay, 0.068, 0.014) * gauss(zn, 0.522, 0.010);
            const trochanterHollow = latMask * gauss(zn, 0.506, 0.016) * clamp(1.0 - 0.60 * adiposeDepots.gluteofemoral, 0.20, 1.0);
            const glutFold = backMask * smoothstep(0.008, 0.024, ay) * smoothstep(0.090, 0.068, ay) * gauss(zn, 0.464, 0.0075);

            d += 4.2 * (0.45 + 0.55 * muscleDef) * gMax
                + 3.0 * (0.40 + 0.60 * muscleDef) * gMedShelf
                - 1.6 * muscleDef * gMaxMedGroove
                - 2.8 * (0.75 + 0.25 * masc) * trochanterHollow
                - 3.0 * glutFold;
            ao -= 0.135 * glutFold + 0.075 * trochanterHollow + 0.045 * muscleDef * gMaxMedGroove;
        }

        // 2G. Thighs: Rectus Femoris, Vastus Lateralis/Medialis, IT Band Groove & Hamstring Tendons
        if (isLeg > 0.2 && zn > 0.285 && zn < 0.488) {
            const relY = ay - legCenterY;
            const rectusFem = isLeg * frontMask * gauss(relY, .16 * (zn - .38), 0.014) * gauss(zn, 0.398, 0.050);
            const vastusLat = isLeg * smoothstep(-0.1, 0.6, nx + 0.65 * Math.abs(ny)) * gauss(relY, 0.024, 0.015) * gauss(zn, 0.388, 0.052);
            const vastusMed = isLeg * frontMask * gauss(relY, -0.019, 0.0125) * gauss(zn, 0.330, 0.024);
            const ham = isLeg * backMask * gauss(relY, 0.0, 0.022) * gauss(zn, 0.385, 0.050);
            const hamCleft = isLeg * backMask * gauss(relY, 0.0, 0.0065) * smoothstep(0.295, 0.325, zn) * smoothstep(0.450, 0.415, zn);
            const hamTendons = isLeg * backMask * gauss(Math.abs(relY), 0.020, 0.0065) * gauss(zn, 0.296, 0.022);
            const itGroove = isLeg * latMask * gauss(relY, 0.032, 0.008) * smoothstep(0.305, 0.340, zn) * smoothstep(0.460, 0.425, zn);

            d += (3.4 * masc + 2.1 * isFem) * (0.35 + 0.8 * muscleDef) * (rectusFem * 0.85 + vastusLat * 0.95 + vastusMed * 1.0 + ham * 0.72)
                + 2.0 * skeletalVis * hamTendons
                - 1.4 * muscleDef * (hamCleft + itGroove);
            const quadGroove = isLeg * frontMask * gauss(relY, 0.013, 0.0060) * gauss(zn, 0.370, 0.042);
            d -= 1.4 * muscleDef * masc * quadGroove;
            ao -= 0.052 * muscleDef * (masc * quadGroove + hamCleft + itGroove);
        }

        // 2H. Calves & Taut Achilles Tendon Cord + Deep Paratenon Hollows + Tibialis Anterior!
        if ((isShin > 0.15 || (isLeg > 0.2 && zn > 0.030 && zn < 0.265))) {
            const relY = ay - legCenterY;
            // Distinct gastrocnemius medial (slightly lower & fuller) and lateral heads tapering sharply down!
            const gastroMed = isLeg * backMask * gauss(relY, -0.014, 0.012) * gauss(zn, 0.194, 0.028);
            const gastroLat = isLeg * backMask * gauss(relY, 0.014, 0.012) * gauss(zn, 0.204, 0.026);
            const gastroCleft = isLeg * backMask * gauss(relY, 0.0, 0.0055) * gauss(zn, 0.198, 0.022);
            const tibAnt = isLeg * smoothstep(-0.05, 0.60, nx + 0.40 * Math.abs(ny)) * gauss(relY, 0.013, 0.012) * gauss(zn, 0.175, 0.042);

            // Sharp Achilles tendon cord emerging from distal gastrocnemius down to calcaneus,
            // flanked on BOTH sides by deep paratenon (retromalleolar) hollows!
            const achZ = smoothstep(0.030, 0.048, zn) * smoothstep(0.152, 0.118, zn);
            const achCord = isLeg * backMask * achZ * gauss(relY, 0.0, 0.0068);
            const achPara = isLeg * backMask * achZ * (gauss(relY, 0.015, 0.0062) + gauss(relY, -0.015, 0.0062));

            d += (4.0 * masc + 1.9 * isFem) * muscleDef * (0.95 * gastroMed + 0.85 * gastroLat + 0.55 * tibAnt)
                - 1.6 * muscleDef * gastroCleft
                + 3.4 * skeletalVis * achCord
                - 2.8 * skeletalVis * achPara;
            ao += 0.028 * skeletalVis * achCord - 0.125 * skeletalVis * achPara - 0.055 * muscleDef * gastroCleft;
        }

        // 2I. Arms & Hands: Biceps/Triceps/Brachioradialis, Olecranon, Knuckles, Dorsal Extensors, Finger Trim & Fingernails!
        if (isArm > 0.30 && zn > 0.385 && zn < 0.785) {
            const bicep = isArm * frontMask * gauss(zn, 0.692, 0.032);
            const tricep = isArm * backMask * gauss(zn, 0.698, 0.034);
            const armLatGroove = isArm * latMask * gauss(zn, 0.692, 0.034);
            const brachio = isArm * smoothstep(-0.1, 0.6, nx + 0.5 * Math.abs(ny)) * gauss(zn, 0.592, 0.030);
            const olecranon = isArm * backMask * gauss(zn, 0.648, 0.010);
            d += (3.6 * masc + 1.4 * isFem) * muscleDef * (bicep + tricep * 0.95 + brachio * 0.72)
                - 1.4 * muscleDef * armLatGroove
                + 2.6 * skeletalVis * olecranon;
            ao -= 0.050 * muscleDef * armLatGroove;

            // Hands: refine slightly elongated distal fingers + dorsal knuckle/tendon relief + fingernail mask!
            if (isHand > 0.35 || zn < 0.508) {
                const hMask = Math.max(isHand, isArm * smoothstep(0.512, 0.492, zn));
                const dorsalFace = smoothstep(0.15, 0.65, ny * sideSign); // dorsal hand faces laterally in rest pose
                const palmarFace = smoothstep(0.15, 0.65, -ny * sideSign);

                // The proxy's MCP row is near 0.478 H. The thumb branches
                // above the index and opposes it rather than curling with it.
                if (zn < 0.478) {
                    const fingerExtMm = (0.478 - zn) * H;
                    // Bend the finger ray toward the palm, progressively from
                    // index to little finger. Preserve arc length through the curl.
                    const ulnar = smoothstep(.095, .035, lx / H);
                    const distal = smoothstep(.478, .432, zn);
                    const bend = (.86 + .54 * ulnar) * (.6 * distal + .4 * smoothstep(.478, .455, zn));
                    sdx -= .22 * (lx - .065 * H) * hMask * distal;
                    const arc = fingerExtMm * (1 - handTrimFrac);
                    sdy -= sideSign * hMask * arc * (1 - Math.cos(bend)) / Math.max(.0001,bend);
                    sdz += hMask * (fingerExtMm - arc * (bend < .0001 ? 1 : Math.sin(bend)/bend));
                }
                // Dorsal MCP knuckle prominences & metacarpal extensor tendon ridges
                const mcpBand = hMask * dorsalFace * gauss(zn, 0.478, 0.0085);
                const extZone = hMask * dorsalFace * smoothstep(0.478, 0.488, zn) * smoothstep(0.514, 0.494, zn);
                const extWave = Math.sin((lx - 55 * stScale) * (0.28 / stScale));
                d += (1.9 * mcpBand * (0.55 + 0.45 * Math.max(0, extWave)) + 1.1 * extZone * Math.max(0, extWave)) * skeletalVis;
                ao -= 0.055 * extZone * Math.max(0, -extWave);

                // Fingernail plate mask (dorsal fingertips + dorsal thumb tip)
                const tipDist = smoothstep(0.444, 0.425, zn);
                const thumbTip = smoothstep(152 * stScale, 172 * stScale, lx) * gauss(zn, 0.456, 0.011);
                const fNail = hMask * smoothstep(0.28, 0.68, ny * sideSign) * clamp(tipDist + thumbTip, 0, 1);
                if (fNail > nailMaskWelded[wi]) nailMaskWelded[wi] = fNail;
                if (palmarFace > 0.3) blush += 0.14 * hMask * palmarFace;
            }
        }

        // 2J. Feet: Medial Longitudinal Arch, Dorsal Extensor Tendons, Subtle Toe Separation & Toenails!
        if (isFoot > 0.25 || (isLeg > 0.25 && zn < 0.058)) {
            const fMask = Math.max(isFoot, isLeg * smoothstep(0.058, 0.042, zn));
            const footT = clamp((lx - footMinX) / footLenMm, 0, 1); // 0 = heel, 1 = toe tips
            const medT = clamp(1.0 - (Math.abs(ly) - footMinY) / footWidthMm, 0, 1); // 1 = medial border, 0 = lateral border

            // Medial longitudinal arch lift on plantar-medial midfoot (footT in 0.25..0.68)
            const archZone = fMask * gauss(footT, 0.46, 0.16) * smoothstep(0.35, 0.88, medT) * smoothstep(0.028, 0.006, zn);
            sdz += (3.5 + 0.45 * archHeightMm) * archZone * stScale;

            // Dorsal foot extensor tendon fan (hallucis & digitorum longus)
            const dorsFoot = fMask * upMask * smoothstep(0.22, 0.38, footT) * smoothstep(0.84, 0.68, footT);
            const fTendWave = Math.sin((Math.abs(ly) - footMinY) * (0.34 / stScale));
            d += 1.25 * skeletalVis * dorsFoot * Math.max(0, fTendWave);
            ao -= 0.045 * dorsFoot * Math.max(0, -fTendWave);

            // Subtle interdigital toe separation groove & toenail plate mask at anterior dorsal tips
            const toeZone = fMask * smoothstep(0.78, 0.90, footT);
            const tNail = toeZone * smoothstep(0.32, 0.72, nz) * smoothstep(0.86, 0.96, footT);
            if (tNail > nailMaskWelded[wi]) nailMaskWelded[wi] = tNail;
            ao -= 0.06 * toeZone * Math.max(0, -fTendWave);
        }

        // Axilla (armpit) natural soft shading
        if (zn > 0.725 && zn < 0.775 && ay > 0.072 && ay < 0.115) {
            const axilla = gauss(zn, 0.752, 0.014) * gauss(ay, 0.090, 0.016) * smoothstep(0.25, -0.35, nz);
            ao -= 0.13 * axilla;
        }

        // =====================================================================
        // LAYER 3: 6-LAYER PARAMETRIC MUSCLE PCSA + 7 ORTHOGONAL ADIPOSE DEPOTS
        //          & GRAVITATIONAL SOFT-TISSUE DROOP (directly from `tissueMap`!)
        // =====================================================================
        // Incorporate orthogonal parametric thickness offset from `anatomical-body.js`!
        // When explicit `look.anatomy` preset is passed, apply full orthogonal amplitude so
        // `gluteofemoral_adipose_female` vs `visceral_older_male` diverge strongly across depots.
        const paramGain = hasExplicitAnatomy ? 1.15 : 0.78;
        d += paramOffArr[wi] * paramGain;

        const dOff = wi * 7;
        const wVisc = depotW[dOff + 0];
        const wSubAb = depotW[dOff + 1];
        const wFlank = depotW[dOff + 2];
        const wGluteo = depotW[dOff + 3];
        const wUpBack = depotW[dOff + 4];
        const wBreast = depotW[dOff + 5];
        const wLimbs = depotW[dOff + 6];

        // Orthogonal gravitational droop proportional to each independent adipose depot & skin elasticity
        const boneClear = 1.0 - 0.88 * clamp(wBoneArr[wi], 0, 1);
        sag += (
            wSubAb * Math.max(0, adiposeDepots.subcutAbdomen - 0.15) * 6.8
            + wFlank * Math.max(0, adiposeDepots.flanks - 0.15) * 4.4
            + wGluteo * Math.max(0, adiposeDepots.gluteofemoral - 0.18) * 6.5
            + wBreast * Math.max(0, adiposeDepots.breast - 0.15) * 8.5
            + wUpBack * Math.max(0, adiposeDepots.upperBack - 0.18) * 2.5
            + wLimbs * Math.max(0, adiposeDepots.limbs - 0.18) * 2.8
        ) * droopScale * boneClear;

        // Infra-abdominal overhang crease when visceral + subcutAbdomen is high
        const abFat = 0.55 * adiposeDepots.subcutAbdomen + 0.45 * adiposeDepots.visceral;
        if (abFat > 0.38) {
            const abOver = clamp((abFat - 0.38) / 0.85, 0, 1);
            const bellyCrease = isTorso * frontMask * gauss(ay, 0, 0.056) * gauss(zn, 0.520, 0.009);
            d -= 3.0 * abOver * abOver * bellyCrease;
            ao -= 0.105 * abOver * bellyCrease;
        }

        // Warm microvascular facial & palm blush
        if (isHead > 0.3) {
            const cheek = frontMask * gauss(ay, 0.028, 0.018) * gauss(zn, 0.916, 0.016);
            const nose = frontMask * gauss(ay, 0, 0.009) * gauss(zn, 0.922, 0.012);
            const ear = latMask * gauss(zn, 0.924, 0.014);
            blush += 0.22 * cheek + 0.18 * nose + 0.25 * ear;
        }

        dispMm[wi] = d * stScale;
        skelDx[wi] = sdx;
        skelDy[wi] = sdy;
        skelDz[wi] = sdz;
        sagMm[wi] = sag * stScale;
        aoField[wi] = clamp(ao, -0.24, 0.07);
        blushField[wi] = clamp(blush, 0, 0.35);
    }

    // Tissue-Aware Adaptive Laplacian Smoothing:
    // PROTECT palpable bone (`bone > 0.35`) & superficial tendons (`tendon > 0.35`) from homogenization
    // while keeping adipose depots silky smooth!
    const smoothDisp = new Float32Array(weldedCount);
    const smoothSag = new Float32Array(weldedCount);
    for (let wi = 0; wi < weldedCount; wi++) {
        const nb = adj[wi];
        if (!nb.length) {
            smoothDisp[wi] = dispMm[wi];
            smoothSag[wi] = sagMm[wi];
            continue;
        }
        let sd = 0, ss = 0;
        for (let k = 0; k < nb.length; k++) {
            sd += dispMm[nb[k]];
            ss += sagMm[nb[k]];
        }
        const invN = 1 / nb.length;
        const crispProtect = Math.max(
            smoothstep(0.20, 0.38, wBoneArr[wi]),
            smoothstep(0.20, 0.38, wTendArr[wi]),
        );
        const avgWeight = (1 - crispProtect) * (0.18 + 0.18 * wAdipArr[wi]) + crispProtect * 0.035;
        smoothDisp[wi] = (1 - avgWeight) * dispMm[wi] + avgWeight * (sd * invN);
        smoothSag[wi] = 0.62 * sagMm[wi] + 0.38 * (ss * invN);
    }

    // Apply watertight skeletal + normal relief + gravity sag displacement and transform back to world space
    for (let wi = 0; wi < weldedCount; wi++) {
        const dm = smoothDisp[wi];
        const sm = smoothSag[wi];
        const lx = localPos[3 * wi] + skelDx[wi] + localNrm[3 * wi] * dm;
        const ly = localPos[3 * wi + 1] + skelDy[wi] + localNrm[3 * wi + 1] * dm;
        const lz = localPos[3 * wi + 2] + skelDz[wi] + localNrm[3 * wi + 2] * dm - sm;
        // Keep tissueMap.localPos in exact sync with sculpted rest geometry!
        tissueMap.localPos[3 * wi] = lx;
        tissueMap.localPos[3 * wi + 1] = ly;
        tissueMap.localPos[3 * wi + 2] = lz;

        const wx = atX + cs * lx - sn * ly;
        const wy = atY + sn * lx + cs * ly;
        const wz = atZ + lz;
        const list = w2vLists[wi];
        for (let k = 0; k < list.length; k++) {
            const v = list[k];
            positionsMm[3 * v] = wx;
            positionsMm[3 * v + 1] = wy;
            positionsMm[3 * v + 2] = wz;
        }
    }

    // Recompute crisp smooth area-weighted normals across all welded vertices & sync into tissueMap
    recomputeWeldedNormals(positionsMm, normals, weld);
    for (let wi = 0; wi < weldedCount; wi++) {
        const v0 = w2vLists[wi][0];
        const nx = normals[3 * v0];
        const ny = normals[3 * v0 + 1];
        const nz = normals[3 * v0 + 2];
        tissueMap.localNrm[3 * wi] = cs * nx + sn * ny;
        tissueMap.localNrm[3 * wi + 1] = -sn * nx + cs * ny;
        tissueMap.localNrm[3 * wi + 2] = nz;
    }

    // Bake subtle anatomical crevice AO + warm hemoglobin modulation into vertex colors
    if (colors && colors.length === nVerts * 3) {
        for (let wi = 0; wi < weldedCount; wi++) {
            const ao = aoField[wi];
            const bl = blushField[wi];
            const nail = nailMaskWelded[wi];
            if (Math.abs(ao) < 1e-4 && bl < 1e-4 && nail < 1e-3) continue;
            const mulR = 1.0 + ao * 0.72 + bl * 0.085 + nail * 0.075;
            const mulG = 1.0 + ao * 0.96 - bl * 0.032 + nail * 0.020;
            const mulB = 1.0 + ao * 1.10 - bl * 0.050 + nail * 0.025;
            const list = w2vLists[wi];
            for (let k = 0; k < list.length; k++) {
                const o = 3 * list[k];
                colors[o] = clamp(colors[o] * mulR, 0, 1);
                colors[o + 1] = clamp(colors[o + 1] * mulG, 0, 1);
                colors[o + 2] = clamp(colors[o + 2] * mulB, 0, 1);
            }
        }
    }

    // Build per-vertex optical channels & initial live tissueState [pressureBlanch, compressionStrain, tensionStretch, nailMask]
    const opticalChannelsWelded = tissueMap.opticalChannels;
    const tissueStateWelded = new Float32Array(weldedCount * 4);
    for (let wi = 0; wi < weldedCount; wi++) {
        tissueStateWelded[4 * wi + 3] = nailMaskWelded[wi];
    }
    const opticalChannels = new Float32Array(nVerts * 4);
    const tissueState = new Float32Array(nVerts * 4);
    for (let i = 0; i < nVerts; i++) {
        const wi = v2w[i];
        const o4 = 4 * i, w4 = 4 * wi;
        opticalChannels[o4]     = opticalChannelsWelded[w4];
        opticalChannels[o4 + 1] = opticalChannelsWelded[w4 + 1];
        opticalChannels[o4 + 2] = opticalChannelsWelded[w4 + 2];
        opticalChannels[o4 + 3] = opticalChannelsWelded[w4 + 3];
        tissueState[o4]     = 0;
        tissueState[o4 + 1] = 0;
        tissueState[o4 + 2] = 0;
        tissueState[o4 + 3] = nailMaskWelded[wi];
    }

    return {
        weld,
        sculpted: true,
        anatomySpec,
        tissueMap,
        opticalChannelsWelded,
        opticalChannels,
        tissueStateWelded,
        tissueState,
        nailMaskWelded,
        muscleDef,
        fatFactor,
        skeletalVis,
        bodyHeightMm: H,
    };
}

// =============================================================================
// Quaternion & Dual-Quaternion Math Helpers
// =============================================================================

function qMul(a, b) {
    const ax = a[0], ay = a[1], az = a[2], aw = a[3];
    const bx = b[0], by = b[1], bz = b[2], bw = b[3];
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ];
}

function qConj(q) {
    return [-q[0], -q[1], -q[2], q[3]];
}

function qNorm(q) {
    const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function qRotVec(q, vx, vy, vz) {
    const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ];
}

function qAngle(q) {
    const w = clamp(Math.abs(q[3]), 0, 1);
    return 2 * Math.acos(w);
}

/**
 * Compute per-bone Dual Quaternions [qr(4), qd(4)] for all slots from rest `startTransforms`
 * and live `boneQuats` / `boneTrans` (metres -> mm), plus dynamic joint angles for
 * scapulohumeral rhythm and pose-space muscle deformation.
 */
export function buildBoneDualQuats(boneQuats, boneTrans, startTransforms, slots = []) {
    const n = startTransforms.length;
    const dq = new Float64Array(n * 8);
    const relQ = new Array(n);

    for (let j = 0; j < n; j++) {
        const qNow = boneQuats[j];
        const tNow = boneTrans[j];
        const s0 = startTransforms[j];
        if (!qNow || !tNow || !s0) {
            dq[j * 8 + 3] = 1; // identity real quat [0,0,0,1], zero dual part
            relQ[j] = [0, 0, 0, 1];
            continue;
        }
        // Relative rotation q = q_now * conj(q_start)
        const qr = qNorm(qMul(qNow, qConj(s0.q)));
        relQ[j] = qr;
        // Relative translation in mm: t = p_now*1000 - R(qr) * (p_start*1000)
        const p0x = s0.p[0] * 1000, p0y = s0.p[1] * 1000, p0z = s0.p[2] * 1000;
        const rp0 = qRotVec(qr, p0x, p0y, p0z);
        const tx = tNow[0] * 1000 - rp0[0];
        const ty = tNow[1] * 1000 - rp0[1];
        const tz = tNow[2] * 1000 - rp0[2];

        // Dual part: qd = 0.5 * (tx, ty, tz, 0) * qr
        const rx = qr[0], ry = qr[1], rz = qr[2], rw = qr[3];
        const dx = 0.5 * (tx * rw + ty * rz - tz * ry);
        const dy = 0.5 * (-tx * rz + ty * rw + tz * rx);
        const dz = 0.5 * (tx * ry - ty * rx + tz * rw);
        const dw = 0.5 * (-tx * rx - ty * ry - tz * rz);

        const o = j * 8;
        dq[o] = rx; dq[o + 1] = ry; dq[o + 2] = rz; dq[o + 3] = rw;
        dq[o + 4] = dx; dq[o + 5] = dy; dq[o + 6] = dz; dq[o + 7] = dw;
    }

    // Extract anatomical joint flexion/elevation angles for Scapulohumeral Rhythm & PSD
    const roles = classifyBoneSlots(slots);
    const relAngle = (a, b) => {
        if (a < 0 || b < 0 || !boneQuats[a] || !boneQuats[b]) return 0;
        const qa = relQ[a], qb = relQ[b];
        const qRel = qNorm(qMul(qConj(qa), qb));
        return qAngle(qRel);
    };
    const armElev = (armIdx) => {
        if (armIdx < 0 || roles.chest < 0 || !boneQuats[armIdx] || !boneQuats[roles.chest]) return 0;
        const qRel = qNorm(qMul(qConj(relQ[roles.chest]), relQ[armIdx]));
        // Arm hangs along -Z in rest pose; compute how much -Z rotates upward toward +Z!
        const dir = qRotVec(qRel, 0, 0, -1);
        // dir[2] = -1 (hanging down) -> 0 (horizontal) -> +1 (straight overhead)
        return Math.acos(clamp(-dir[2], -1, 1));
    };

    const jointAngles = {
        shoulderElevL: armElev(roles.upperArmL),
        shoulderElevR: armElev(roles.upperArmR),
        elbowFlexL: relAngle(roles.upperArmL, roles.forearmL),
        elbowFlexR: relAngle(roles.upperArmR, roles.forearmR),
        hipFlexL: relAngle(roles.pelvis, roles.thighL),
        hipFlexR: relAngle(roles.pelvis, roles.thighR),
        kneeFlexL: relAngle(roles.thighL, roles.shinL),
        kneeFlexR: relAngle(roles.thighR, roles.shinR),
    };

    return { dq, relQ, roles, jointAngles };
}

/**
 * Build a compact welded joint-zone topology cache for post-DQS elastic dermis relaxation
 * and local smooth normal recomputation on actively bent joints (shoulders, hips, elbows, knees).
 * Cached directly on `restMm` (via WeakMap) so repeated frames incur zero setup cost.
 */
const _jointZoneCache = new WeakMap();

export function getJointZoneTopology(restMm, index, weight, roles) {
    let cached = _jointZoneCache.get(restMm);
    if (cached) return cached;

    const nVerts = (restMm.length / 3) | 0;
    const isShoulderL = (v) => {
        if (roles.chest < 0 || roles.upperArmL < 0) return 0;
        let wc = 0, wa = 0;
        for (let q = 0; q < 4; q++) {
            const b = index[4 * v + q];
            if (b === roles.chest) wc += weight[4 * v + q];
            else if (b === roles.upperArmL) wa += weight[4 * v + q];
        }
        return wc > 0.02 && wa > 0.02 ? 4 * wc * wa : 0;
    };
    const isShoulderR = (v) => {
        if (roles.chest < 0 || roles.upperArmR < 0) return 0;
        let wc = 0, wa = 0;
        for (let q = 0; q < 4; q++) {
            const b = index[4 * v + q];
            if (b === roles.chest) wc += weight[4 * v + q];
            else if (b === roles.upperArmR) wa += weight[4 * v + q];
        }
        return wc > 0.02 && wa > 0.02 ? 4 * wc * wa : 0;
    };
    const isHipL = (v) => {
        if (roles.pelvis < 0 || roles.thighL < 0) return 0;
        let wp = 0, wt = 0;
        for (let q = 0; q < 4; q++) {
            const b = index[4 * v + q];
            if (b === roles.pelvis) wp += weight[4 * v + q];
            else if (b === roles.thighL) wt += weight[4 * v + q];
        }
        return wp > 0.02 && wt > 0.02 ? 4 * wp * wt : 0;
    };
    const isHipR = (v) => {
        if (roles.pelvis < 0 || roles.thighR < 0) return 0;
        let wp = 0, wt = 0;
        for (let q = 0; q < 4; q++) {
            const b = index[4 * v + q];
            if (b === roles.pelvis) wp += weight[4 * v + q];
            else if (b === roles.thighR) wt += weight[4 * v + q];
        }
        return wp > 0.02 && wt > 0.02 ? 4 * wp * wt : 0;
    };

    // Tag all vertices belonging to any triangle touching a shoulder/hip transition zone,
    // and dilate 2 topological rings outward so elastic relaxation tapers smoothly into chest & arm!
    const zoneTag = new Uint8Array(nVerts); // bitmask: 1=shL, 2=shR, 4=hipL, 8=hipR
    const vMask = new Float32Array(nVerts);
    for (let v = 0; v < nVerts; v++) {
        const sL = isShoulderL(v), sR = isShoulderR(v), hL = isHipL(v), hR = isHipR(v);
        if (sL > 0) { zoneTag[v] |= 1; vMask[v] = Math.max(vMask[v], sL); }
        if (sR > 0) { zoneTag[v] |= 2; vMask[v] = Math.max(vMask[v], sR); }
        if (hL > 0) { zoneTag[v] |= 4; vMask[v] = Math.max(vMask[v], hL); }
        if (hR > 0) { zoneTag[v] |= 8; vMask[v] = Math.max(vMask[v], hR); }
    }

    // Dilate shoulder/hip zone by 2 rings using spatial-hash vertex keys, PLUS 2 extra rings
    // exclusively on the anterior/inferior deltopectoral-axilla crease (below superior deltoid cap)
    // so extreme +2.35 rad overhead reach bridges smoothly from chest to arm with zero sharp crease
    // and zero superior-deltoid area collapse!
    let sumShZ = 0, cntShZ = 0;
    for (let v = 0; v < nVerts; v++) {
        if (zoneTag[v] & 3) { sumShZ += restMm[3 * v + 2]; cntShZ++; }
    }
    const shMidZ = cntShZ > 0 ? (sumShZ / cntShZ) : 1425;
    const expandZone = (rings) => {
        const keyOf = (v) => `${Math.round(restMm[3 * v] * 4)},${Math.round(restMm[3 * v + 1] * 4)},${Math.round(restMm[3 * v + 2] * 4)}`;
        for (let r = 0; r < rings; r++) {
            const keyTag = new Map();
            for (let t = 0; t + 2 < nVerts; t += 3) {
                const m = zoneTag[t] | zoneTag[t + 1] | zoneTag[t + 2];
                const propM = r < 2 ? m : (m & 3);
                if (!propM) continue;
                if (r >= 2) {
                    const tz = (restMm[3 * t + 2] + restMm[3 * (t + 1) + 2] + restMm[3 * (t + 2) + 2]) / 3;
                    if (tz > shMidZ + 12) continue; // keep superior deltoid cap crisp & non-shrinking!
                }
                for (let k = 0; k < 3; k++) {
                    const kk = keyOf(t + k);
                    keyTag.set(kk, (keyTag.get(kk) ?? 0) | propM);
                }
            }
            for (let v = 0; v < nVerts; v++) {
                const m = keyTag.get(keyOf(v));
                if (m && !zoneTag[v]) {
                    if (r >= 2 && restMm[3 * v + 2] > shMidZ + 12) continue;
                    zoneTag[v] = m;
                    vMask[v] = Math.max(vMask[v], r === 0 ? 0.62 : r === 1 ? 0.36 : r === 2 ? 0.22 : 0.10);
                }
            }
        }
    };
    expandZone(4);

    // Collect triangles touching active joint zones (and 1-ring boundary verts so relaxation pins cleanly)
    const activeTriStarts = [];
    const triTouch = new Uint8Array(nVerts);
    for (let t = 0; t + 2 < nVerts; t += 3) {
        const mask = zoneTag[t] | zoneTag[t + 1] | zoneTag[t + 2];
        if (mask) {
            activeTriStarts.push(t);
            triTouch[t] |= mask;
            triTouch[t + 1] |= mask;
            triTouch[t + 2] |= mask;
        }
    }

    // Weld ONLY the vertices in `triTouch` (tiny subset: ~1500 welded verts instead of full mesh!)
    const map = new Map();
    const localW2V = [];
    const v2lw = new Int32Array(nVerts).fill(-1);
    const lwTag = [];
    const lwMask = [];

    for (let tIdx = 0; tIdx < activeTriStarts.length; tIdx++) {
        const t = activeTriStarts[tIdx];
        for (let k = 0; k < 3; k++) {
            const v = t + k;
            if (v2lw[v] >= 0) continue;
            const key = `${Math.round(restMm[3 * v] * 4)},${Math.round(restMm[3 * v + 1] * 4)},${Math.round(restMm[3 * v + 2] * 4)}`;
            let lw = map.get(key);
            if (lw === undefined) {
                lw = localW2V.length;
                map.set(key, lw);
                localW2V.push([]);
                lwTag.push(0);
                lwMask.push(0);
            }
            v2lw[v] = lw;
            localW2V[lw].push(v);
            lwTag[lw] |= zoneTag[v];
            if (vMask[v] > lwMask[lw]) lwMask[lw] = vMask[v];
        }
    }

    const nLW = localW2V.length;
    const adjSets = Array.from({ length: nLW }, () => new Set());
    for (let tIdx = 0; tIdx < activeTriStarts.length; tIdx++) {
        const t = activeTriStarts[tIdx];
        const a = v2lw[t], b = v2lw[t + 1], c = v2lw[t + 2];
        if (a !== b) { adjSets[a].add(b); adjSets[b].add(a); }
        if (b !== c) { adjSets[b].add(c); adjSets[c].add(b); }
        if (c !== a) { adjSets[c].add(a); adjSets[a].add(c); }
    }
    const adj = adjSets.map(s => Int32Array.from(s));

    // Smooth the relaxation mask over 2 rings so transitions into rigid chest/arm are C1 continuous
    // (boundary vertices with zoneTag == 0 stay pinned at mask = 0!)
    const maskArr = Float32Array.from(lwMask);
    const maskTmp = new Float32Array(nLW);
    for (let pass = 0; pass < 2; pass++) {
        maskTmp.set(maskArr);
        for (let i = 0; i < nLW; i++) {
            if (!lwTag[i]) { maskArr[i] = 0; continue; }
            const nb = adj[i];
            if (!nb.length) continue;
            let s = maskTmp[i];
            for (let k = 0; k < nb.length; k++) s += maskTmp[nb[k]];
            maskArr[i] = Math.min(1, (s / (nb.length + 1)) * 1.15);
        }
    }

    cached = {
        nLW,
        localW2V,
        adj,
        lwTag: Uint8Array.from(lwTag),
        lwMask: maskArr,
        activeTriStarts: Int32Array.from(activeTriStarts),
        v2lw,
    };
    _jointZoneCache.set(restMm, cached);
    return cached;
}

/**
 * Exact Antipodality-Corrected Dual-Quaternion Skinning (Kavan et al. 2008)
 * with dynamic Scapulohumeral Clavicle Elevation, Pose-Space Muscle Bulge (PSD),
 * and shrink-free Taubin Elastic Dermis Relaxation on extreme joint bends!
 *
 * Writes skinned positions (mm, or metres if `outputMeters: true`) into `outPos`
 * and unit normals into `outNrm`.
 */
export function computeDualQuaternionSkinning(
    restMm,
    restNormals,
    index,
    weight,
    boneQuats,
    boneTrans,
    startTransforms,
    outPos,
    outNrm,
    options = {}
) {
    // Optional live 6-layer SoftTissueBodySolver rest-space displacement + welded normal recomputation
    let srcRest = restMm;
    let srcNormals = restNormals;
    const stDisp = options.softTissueDispLocalMm ?? options.softTissueSolver?.dispLocalMm ?? null;
    const stWeld = options.weld ?? options.softTissueSolver?.tissueMap?.weld ?? null;
    if (stDisp && stWeld && stDisp.length === stWeld.weldedCount * 3) {
        const yaw = options.yaw ?? 0;
        const csY = Math.cos(yaw), snY = Math.sin(yaw);
        srcRest = options._deformedRestBuf ?? new Float32Array(restMm.length);
        srcNormals = options._deformedNrmBuf ?? new Float32Array(restNormals.length);
        const { nVerts, v2w } = stWeld;
        for (let vi = 0; vi < nVerts; vi++) {
            const wi3 = 3 * v2w[vi];
            const o3 = 3 * vi;
            const dlx = stDisp[wi3], dly = stDisp[wi3 + 1], dlz = stDisp[wi3 + 2];
            srcRest[o3]     = restMm[o3]     + (csY * dlx - snY * dly);
            srcRest[o3 + 1] = restMm[o3 + 1] + (snY * dlx + csY * dly);
            srcRest[o3 + 2] = restMm[o3 + 2] + dlz;
        }
        recomputeWeldedNormals(srcRest, srcNormals, stWeld);
    }

    const slots = options.slots ?? [];
    const enableAnatomy = options.enablePoseAnatomy !== false;
    const posScale = options.outputMeters ? 0.001 : 1.0;
    const muscleGain = clamp(Number(options.muscle ?? 0.72), 0.15, 1.0);
    const { dq, roles, jointAngles } = buildBoneDualQuats(boneQuats, boneTrans, startTransforms, slots);

    // Precompute rest-pose anatomical landmarks (in mm) from `startTransforms` for scapulohumeral & PSD
    const hasShL = enableAnatomy && roles.chest >= 0 && roles.upperArmL >= 0 && jointAngles.shoulderElevL > 0.25;
    const hasShR = enableAnatomy && roles.chest >= 0 && roles.upperArmR >= 0 && jointAngles.shoulderElevR > 0.25;
    const hasElL = enableAnatomy && roles.upperArmL >= 0 && roles.forearmL >= 0 && jointAngles.elbowFlexL > 0.20;
    const hasElR = enableAnatomy && roles.upperArmR >= 0 && roles.forearmR >= 0 && jointAngles.elbowFlexR > 0.20;
    const hasHipL = enableAnatomy && roles.pelvis >= 0 && roles.thighL >= 0 && jointAngles.hipFlexL > 0.20;
    const hasHipR = enableAnatomy && roles.pelvis >= 0 && roles.thighR >= 0 && jointAngles.hipFlexR > 0.20;
    const hasKneeL = enableAnatomy && roles.thighL >= 0 && roles.shinL >= 0 && jointAngles.kneeFlexL > 0.20;
    const hasKneeR = enableAnatomy && roles.thighR >= 0 && roles.shinR >= 0 && jointAngles.kneeFlexR > 0.20;
    const anyPsd = hasShL || hasShR || hasElL || hasElR || hasHipL || hasHipR || hasKneeL || hasKneeR;

    const pChest = roles.chest >= 0 && startTransforms[roles.chest] ? startTransforms[roles.chest].p : null;
    const pPelvis = roles.pelvis >= 0 && startTransforms[roles.pelvis] ? startTransforms[roles.pelvis].p : null;
    const pArmL = roles.upperArmL >= 0 && startTransforms[roles.upperArmL] ? startTransforms[roles.upperArmL].p : null;
    const pArmR = roles.upperArmR >= 0 && startTransforms[roles.upperArmR] ? startTransforms[roles.upperArmR].p : null;
    const pThighL = roles.thighL >= 0 && startTransforms[roles.thighL] ? startTransforms[roles.thighL].p : null;
    const pThighR = roles.thighR >= 0 && startTransforms[roles.thighR] ? startTransforms[roles.thighR].p : null;

    // Scapulohumeral elevation amounts (mm): realistic 24 mm acromion/clavicle lift (Codman rhythm)
    // + exact posed glenohumeral joint centers for post-DQS deltoid/axilla soft-tissue sliding corrective!
    const shFactorL = hasShL ? smoothstep(0.32, 2.25, jointAngles.shoulderElevL) : 0;
    const shFactorR = hasShR ? smoothstep(0.32, 2.25, jointAngles.shoulderElevR) : 0;
    const shLiftL = 24.0 * shFactorL;
    const shLiftR = 24.0 * shFactorR;
    const bicepBulgeL = hasElL ? 7.5 * muscleGain * smoothstep(0.22, 1.55, jointAngles.elbowFlexL) : 0;
    const bicepBulgeR = hasElR ? 7.5 * muscleGain * smoothstep(0.22, 1.55, jointAngles.elbowFlexR) : 0;
    const quadBulgeL = (hasHipL || hasKneeL)
        ? 6.5 * muscleGain * Math.max(smoothstep(0.25, 1.25, jointAngles.hipFlexL), smoothstep(0.30, 1.55, jointAngles.kneeFlexL))
        : 0;
    const quadBulgeR = (hasHipR || hasKneeR)
        ? 6.5 * muscleGain * Math.max(smoothstep(0.25, 1.25, jointAngles.hipFlexR), smoothstep(0.30, 1.55, jointAngles.kneeFlexR))
        : 0;

    // Chest & shoulder rest anchor coordinates (mm)
    const chestZ = pChest ? pChest[2] * 1000 : 1430;
    const chestX = pChest ? pChest[0] * 1000 : 35;
    const chestY = pChest ? pChest[1] * 1000 : 0;
    const armLY = pArmL ? pArmL[1] * 1000 : 208;
    const armLZ = pArmL ? pArmL[2] * 1000 : 1349;
    const armRY = pArmR ? pArmR[1] * 1000 : -208;
    const armRZ = pArmR ? pArmR[2] * 1000 : 1349;
    const pelvZ = pPelvis ? pPelvis[2] * 1000 : 964;
    const thighLY = pThighL ? pThighL[1] * 1000 : 100;
    const thighLZ = pThighL ? pThighL[2] * 1000 : 737;
    const thighRY = pThighR ? pThighR[1] * 1000 : -100;
    const thighRZ = pThighR ? pThighR[2] * 1000 : 737;

    // Compute posed glenohumeral joint centers (mm) by transforming rest GH pivot with chest transform
    const evalBonePos = (slotIdx, rx, ry, rz) => {
        if (slotIdx < 0) return [rx, ry, rz];
        const o = slotIdx * 8;
        const qr = [dq[o], dq[o + 1], dq[o + 2], dq[o + 3]];
        const qd = [dq[o + 4], dq[o + 5], dq[o + 6], dq[o + 7]];
        const tx = 2 * (-qd[3] * qr[0] + qd[0] * qr[3] - qd[1] * qr[2] + qd[2] * qr[1]);
        const ty = 2 * (-qd[3] * qr[1] + qd[0] * qr[2] + qd[1] * qr[3] - qd[2] * qr[0]);
        const tz = 2 * (-qd[3] * qr[2] - qd[0] * qr[1] + qd[1] * qr[0] + qd[2] * qr[3]);
        const rv = qRotVec(qr, rx, ry, rz);
        return [rv[0] + tx, rv[1] + ty, rv[2] + tz];
    };
    const chestFwdRest = roles.chest >= 0 && startTransforms[roles.chest] ? qRotVec(startTransforms[roles.chest].q, 1, 0, 0) : [1, 0, 0];
    const chestFwdNow = roles.chest >= 0 && boneQuats[roles.chest] ? qRotVec(boneQuats[roles.chest], 1, 0, 0) : [1, 0, 0];
    const chestLeftRest = roles.chest >= 0 && startTransforms[roles.chest] ? qRotVec(startTransforms[roles.chest].q, 0, 1, 0) : [0, 1, 0];
    const armSpanL = pArmL ? ((pArmL[0] * 1000 - chestX) * chestLeftRest[0] + (pArmL[1] * 1000 - chestY) * chestLeftRest[1]) : 208;
    const armSpanR = pArmR ? ((pArmR[0] * 1000 - chestX) * chestLeftRest[0] + (pArmR[1] * 1000 - chestY) * chestLeftRest[1]) : -208;
    const ghRestL = [
        chestX - 10 * chestFwdRest[0] + armSpanL * 0.88 * chestLeftRest[0],
        chestY - 10 * chestFwdRest[1] + armSpanL * 0.88 * chestLeftRest[1],
        chestZ + 18,
    ];
    const ghRestR = [
        chestX - 10 * chestFwdRest[0] + armSpanR * 0.88 * chestLeftRest[0],
        chestY - 10 * chestFwdRest[1] + armSpanR * 0.88 * chestLeftRest[1],
        chestZ + 18,
    ];
    const ghPosedL = hasShL ? evalBonePos(roles.chest, ghRestL[0], ghRestL[1], ghRestL[2]) : null;
    const ghPosedR = hasShR ? evalBonePos(roles.chest, ghRestR[0], ghRestR[1], ghRestR[2]) : null;
    const armNowL = hasShL && boneTrans[roles.upperArmL] ? boneTrans[roles.upperArmL].map(v => v * 1000) : null;
    const armNowR = hasShR && boneTrans[roles.upperArmR] ? boneTrans[roles.upperArmR].map(v => v * 1000) : null;
    const makeAxis = (a, b) => {
        if (!a || !b) return [0, 0, 1];
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        const l = Math.hypot(dx, dy, dz) || 1;
        return [dx / l, dy / l, dz / l];
    };
    const humAxisL = makeAxis(ghPosedL, armNowL);
    const humAxisR = makeAxis(ghPosedR, armNowR);

    const len = srcRest.length;
    for (let i = 0, v = 0; v < len; i += 4, v += 3) {
        let x = srcRest[v];
        let y = srcRest[v + 1];
        let z = srcRest[v + 2];
        const restX0 = x, restY0 = y, restZ0 = z;
        const a = srcNormals[v];
        const b = srcNormals[v + 1];
        const c = srcNormals[v + 2];

        // -----------------------------------------------------------------
        // Dynamic Pose-Space Anatomy (applied smoothly in rest space prior to DQS)
        // -----------------------------------------------------------------
        if (anyPsd) {
            const b0 = index[i];
            const b1 = index[i + 1];

            // 1. Scapulohumeral Rhythm: elevate superior clavicle/acromion/upper-trapezius girdle
            //    and smoothly draw lateral pectoralis/anterior axillary fold superiorly with arm elevation
            if (shLiftL > 0 && (b0 === roles.chest || b0 === roles.upperArmL || b1 === roles.upperArmL || b1 === roles.chest)) {
                const dyL = (x - chestX) * chestLeftRest[0] + (y - chestY) * chestLeftRest[1];
                if (dyL > 30 && z > chestZ - 42 && z < chestZ + 125) {
                    const latT = smoothstep(30, Math.max(105, Math.abs(armSpanL)), dyL);
                    const zT = smoothstep(chestZ - 42, chestZ + 28, z) * smoothstep(chestZ + 125, chestZ + 55, z);
                    const shEnv = latT * zT;
                    if (shEnv > 0.01) {
                        z += shLiftL * shEnv;
                        x -= shLiftL * 0.25 * shEnv * chestLeftRest[0];
                        y -= shLiftL * 0.25 * shEnv * chestLeftRest[1];
                    }
                }
            }
            if (shLiftR > 0 && (b0 === roles.chest || b0 === roles.upperArmR || b1 === roles.upperArmR || b1 === roles.chest)) {
                const dyR = -((x - chestX) * chestLeftRest[0] + (y - chestY) * chestLeftRest[1]);
                if (dyR > 30 && z > chestZ - 42 && z < chestZ + 125) {
                    const latT = smoothstep(30, Math.max(105, Math.abs(armSpanR)), dyR);
                    const zT = smoothstep(chestZ - 42, chestZ + 28, z) * smoothstep(chestZ + 125, chestZ + 55, z);
                    const shEnv = latT * zT;
                    if (shEnv > 0.01) {
                        z += shLiftR * shEnv;
                        x += shLiftR * 0.25 * shEnv * chestLeftRest[0];
                        y += shLiftR * 0.25 * shEnv * chestLeftRest[1];
                    }
                }
            }

            // 2. Biceps contraction bulge on elbow flexion
            if (bicepBulgeL > 0 && (b0 === roles.upperArmL || b1 === roles.upperArmL)) {
                const env = gauss(z, armLZ - 70, 58) * smoothstep(0.05, 0.65, a);
                if (env > 0.02) {
                    const bl = bicepBulgeL * env;
                    x += a * bl; y += b * bl; z += c * bl;
                }
            }
            if (bicepBulgeR > 0 && (b0 === roles.upperArmR || b1 === roles.upperArmR)) {
                const env = gauss(z, armRZ - 70, 58) * smoothstep(0.05, 0.65, a);
                if (env > 0.02) {
                    const bl = bicepBulgeR * env;
                    x += a * bl; y += b * bl; z += c * bl;
                }
            }

            // 3. Quadriceps tension & hip/glute fullness in deep squat / hip flexion (anti-pinch!)
            if (quadBulgeL > 0 && (b0 === roles.thighL || b1 === roles.thighL || b0 === roles.pelvis)) {
                const quadEnv = gauss(z, thighLZ - 20, 105) * gauss(y, thighLY, 85) * smoothstep(-0.1, 0.65, a);
                const hipRing = gauss(z, pelvZ - 90, 62) * gauss(y, thighLY, 75) * smoothstep(-0.35, 0.45, -a + 0.5 * Math.abs(b));
                const bl = quadBulgeL * (0.85 * quadEnv + 0.70 * hipRing);
                if (bl > 0.05) {
                    x += a * bl; y += b * bl; z += c * bl;
                }
            }
            if (quadBulgeR > 0 && (b0 === roles.thighR || b1 === roles.thighR || b0 === roles.pelvis)) {
                const quadEnv = gauss(z, thighRZ - 20, 105) * gauss(y, thighRY, 85) * smoothstep(-0.1, 0.65, a);
                const hipRing = gauss(z, pelvZ - 90, 62) * gauss(y, thighRY, 75) * smoothstep(-0.35, 0.45, -a + 0.5 * Math.abs(b));
                const bl = quadBulgeR * (0.85 * quadEnv + 0.70 * hipRing);
                if (bl > 0.05) {
                    x += a * bl; y += b * bl; z += c * bl;
                }
            }
        }

        // -----------------------------------------------------------------
        // Exact Antipodality-Corrected Dual-Quaternion Blending (Kavan 2008)
        // -----------------------------------------------------------------
        const o0 = index[i] * 8;
        const p0x = dq[o0], p0y = dq[o0 + 1], p0z = dq[o0 + 2], p0w = dq[o0 + 3];
        let rx = 0, ry = 0, rz = 0, rw = 0;
        let dx = 0, dy = 0, dz = 0, dw = 0;

        for (let k = 0; k < 4; k++) {
            let w = weight[i + k];
            if (!w) continue;
            const o = index[i + k] * 8;
            const qx = dq[o], qy = dq[o + 1], qz = dq[o + 2], qw = dq[o + 3];
            if (k > 0 && (qx * p0x + qy * p0y + qz * p0z + qw * p0w) < 0) w = -w;
            rx += w * qx; ry += w * qy; rz += w * qz; rw += w * qw;
            dx += w * dq[o + 4]; dy += w * dq[o + 5]; dz += w * dq[o + 6]; dw += w * dq[o + 7];
        }

        const rLen = Math.hypot(rx, ry, rz, rw) || 1;
        const invR = 1 / rLen;
        rx *= invR; ry *= invR; rz *= invR; rw *= invR;
        dx *= invR; dy *= invR; dz *= invR; dw *= invR;

        const tx = 2 * (-dw * rx + dx * rw - dy * rz + dz * ry);
        const ty = 2 * (-dw * ry + dx * rz + dy * rw - dz * rx);
        const tz = 2 * (-dw * rz - dx * ry + dy * rx + dz * rw);

        const ux = 2 * (ry * z - rz * y);
        const uy = 2 * (rz * x - rx * z);
        const uz = 2 * (rx * y - ry * x);
        let px = x + rw * ux + (ry * uz - rz * uy) + tx;
        let py = y + rw * uy + (rz * ux - rx * uz) + ty;
        let pz = z + rw * uz + (rx * uy - ry * ux) + tz;

        // Post-DQS Glenohumeral Soft-Tissue Slide Corrective (smoothly wraps overhanging
        // posterior deltoid up along the raised humeral head AND prevents inward anterior axilla tuck!)
        if (shFactorL > 0.08 && ghPosedL) {
            const distRest = Math.hypot(restX0 - ghRestL[0], restY0 - ghRestL[1], restZ0 - ghRestL[2]);
            if (distRest < 140) {
                const env = smoothstep(140, 35, distRest) * shFactorL;
                const ox = px - ghPosedL[0], oy = py - ghPosedL[1], oz = pz - ghPosedL[2];
                const along = ox * humAxisL[0] + oy * humAxisL[1] + oz * humAxisL[2];
                if (along < 20) {
                    const pull = smoothstep(20, -60, along) * env;
                    const liftDist = Math.min(72, (-along + 20) * 0.85) * pull;
                    const restFwd = (restX0 - chestX) * chestFwdRest[0] + (restY0 - chestY) * chestFwdRest[1];
                    const antBridge = smoothstep(5, 55, restFwd) * smoothstep(chestZ + 5, chestZ - 55, restZ0) * 5.0 * pull;
                    px += humAxisL[0] * liftDist - ox * 0.30 * pull + chestFwdNow[0] * antBridge;
                    py += humAxisL[1] * liftDist - oy * 0.30 * pull + chestFwdNow[1] * antBridge;
                    pz += humAxisL[2] * liftDist - oz * 0.22 * pull + chestFwdNow[2] * antBridge;
                }
            }
        }
        if (shFactorR > 0.08 && ghPosedR) {
            const distRest = Math.hypot(restX0 - ghRestR[0], restY0 - ghRestR[1], restZ0 - ghRestR[2]);
            if (distRest < 140) {
                const env = smoothstep(140, 35, distRest) * shFactorR;
                const ox = px - ghPosedR[0], oy = py - ghPosedR[1], oz = pz - ghPosedR[2];
                const along = ox * humAxisR[0] + oy * humAxisR[1] + oz * humAxisR[2];
                if (along < 20) {
                    const pull = smoothstep(20, -60, along) * env;
                    const liftDist = Math.min(72, (-along + 20) * 0.85) * pull;
                    const restFwd = (restX0 - chestX) * chestFwdRest[0] + (restY0 - chestY) * chestFwdRest[1];
                    const antBridge = smoothstep(5, 55, restFwd) * smoothstep(chestZ + 5, chestZ - 55, restZ0) * 5.0 * pull;
                    px += humAxisR[0] * liftDist - ox * 0.30 * pull + chestFwdNow[0] * antBridge;
                    py += humAxisR[1] * liftDist - oy * 0.30 * pull + chestFwdNow[1] * antBridge;
                    pz += humAxisR[2] * liftDist - oz * 0.22 * pull + chestFwdNow[2] * antBridge;
                }
            }
        }

        outPos[v] = px * posScale;
        outPos[v + 1] = py * posScale;
        outPos[v + 2] = pz * posScale;

        const nux = 2 * (ry * c - rz * b);
        const nuy = 2 * (rz * a - rx * c);
        const nuz = 2 * (rx * b - ry * a);
        const nx = a + rw * nux + (ry * nuz - rz * nuy);
        const ny = b + rw * nuy + (rz * nux - rx * nuz);
        const nz = c + rw * nuz + (rx * nuy - ry * nux);
        const nl = Math.hypot(nx, ny, nz) || 1;
        outNrm[v] = nx / nl;
        outNrm[v + 1] = ny / nl;
        outNrm[v + 2] = nz / nl;
    }

    // -----------------------------------------------------------------
    // Post-DQS Elastic Dermis Relaxation & Smooth Normal Recomputation
    // ONLY on actively bent shoulder/hip joint zones (eliminates 135° shoulder crease & hip pinch!)
    // -----------------------------------------------------------------
    const relaxShL = enableAnatomy ? smoothstep(0.65, 2.20, jointAngles.shoulderElevL) : 0;
    const relaxShR = enableAnatomy ? smoothstep(0.65, 2.20, jointAngles.shoulderElevR) : 0;
    const relaxHipL = enableAnatomy ? smoothstep(0.55, 1.35, jointAngles.hipFlexL) : 0;
    const relaxHipR = enableAnatomy ? smoothstep(0.55, 1.35, jointAngles.hipFlexR) : 0;
    const maxRelax = Math.max(relaxShL, relaxShR, relaxHipL, relaxHipR);

    if (maxRelax > 0.02) {
        const topo = getJointZoneTopology(restMm, index, weight, roles);
        const { nLW, localW2V, adj, lwTag, lwMask, activeTriStarts, v2lw } = topo;
        if (nLW > 0) {
            const wPos = new Float32Array(nLW * 3);
            const wTmp = new Float32Array(nLW * 3);
            const wStrength = new Float32Array(nLW);
            const wAxilla = new Float32Array(nLW);
            for (let i = 0; i < nLW; i++) {
                const v0 = localW2V[i][0];
                wPos[3 * i] = outPos[3 * v0];
                wPos[3 * i + 1] = outPos[3 * v0 + 1];
                wPos[3 * i + 2] = outPos[3 * v0 + 2];
                const tag = lwTag[i];
                let gain = 0;
                if (tag & 1) gain = Math.max(gain, relaxShL);
                if (tag & 2) gain = Math.max(gain, relaxShR);
                if (tag & 4) gain = Math.max(gain, relaxHipL * 0.75);
                if (tag & 8) gain = Math.max(gain, relaxHipR * 0.75);
                wStrength[i] = lwMask[i] * gain;
                // Anterior/inferior deltopectoral-axilla crease mask (below shoulder top) gets extra unwrap passes
                // without shrinking the superior deltoid dome!
                if (tag & 3) {
                    const rz = restMm[3 * v0 + 2];
                    const axEnv = smoothstep(chestZ + 18, chestZ - 26, rz);
                    wAxilla[i] = lwMask[i] * ((tag & 1 ? relaxShL : 0) + (tag & 2 ? relaxShR : 0)) * axEnv;
                }
            }
            // Elastic dermis relaxation: 12 broad passes across joint zone + 12 extra focused passes
            // across the wider 4-ring anterior deltopectoral/axilla fold so it bridges smoothly at +2.35 rad!
            const isShoulderActive = Math.max(relaxShL, relaxShR) > 0.35;
            const passes = isShoulderActive ? 24 : 6;
            for (let pass = 0; pass < passes; pass++) {
                const step = isShoulderActive ? 0.48 : ((pass % 2 === 0) ? 0.50 : -0.32);
                wTmp.set(wPos);
                for (let i = 0; i < nLW; i++) {
                    const st = (isShoulderActive && pass >= 12) ? wAxilla[i] : wStrength[i];
                    if (st <= 1e-4) continue;
                    const nb = adj[i];
                    if (!nb.length) continue;
                    let ax = 0, ay = 0, az = 0;
                    for (let k = 0; k < nb.length; k++) {
                        const j = 3 * nb[k];
                        ax += wTmp[j]; ay += wTmp[j + 1]; az += wTmp[j + 2];
                    }
                    const invN = 1 / nb.length;
                    const f = step * st;
                    const o = 3 * i;
                    wPos[o] = wTmp[o] + f * (ax * invN - wTmp[o]);
                    wPos[o + 1] = wTmp[o + 1] + f * (ay * invN - wTmp[o + 1]);
                    wPos[o + 2] = wTmp[o + 2] + f * (az * invN - wTmp[o + 2]);
                }
            }
            // Write relaxed positions back to all coincident vertices
            for (let i = 0; i < nLW; i++) {
                if (wStrength[i] <= 1e-4) continue;
                const px = wPos[3 * i], py = wPos[3 * i + 1], pz = wPos[3 * i + 2];
                const list = localW2V[i];
                for (let k = 0; k < list.length; k++) {
                    const v = 3 * list[k];
                    outPos[v] = px; outPos[v + 1] = py; outPos[v + 2] = pz;
                }
            }
            // Recompute smooth area-weighted normals on the relaxed joint-zone triangles,
            // plus 2-pass normal smoothing on active shoulder creases so lighting flows without sharp specular breaks!
            const nAcc = new Float64Array(nLW * 3);
            for (let ti = 0; ti < activeTriStarts.length; ti++) {
                const t = activeTriStarts[ti];
                const o0 = 3 * t, o1 = 3 * (t + 1), o2 = 3 * (t + 2);
                const e1x = outPos[o1] - outPos[o0], e1y = outPos[o1 + 1] - outPos[o0 + 1], e1z = outPos[o1 + 2] - outPos[o0 + 2];
                const e2x = outPos[o2] - outPos[o0], e2y = outPos[o2 + 1] - outPos[o0 + 1], e2z = outPos[o2 + 2] - outPos[o0 + 2];
                const nx = e1y * e2z - e1z * e2y;
                const ny = e1z * e2x - e1x * e2z;
                const nz = e1x * e2y - e1y * e2x;
                for (let k = 0; k < 3; k++) {
                    const lw = 3 * v2lw[t + k];
                    nAcc[lw] += nx; nAcc[lw + 1] += ny; nAcc[lw + 2] += nz;
                }
            }
            const nSm = new Float64Array(nLW * 3);
            for (let i = 0; i < nLW; i++) {
                const o = 3 * i;
                const nl = Math.hypot(nAcc[o], nAcc[o + 1], nAcc[o + 2]) || 1;
                nSm[o] = nAcc[o] / nl; nSm[o + 1] = nAcc[o + 1] / nl; nSm[o + 2] = nAcc[o + 2] / nl;
            }
            if (isShoulderActive) {
                const nTmp = new Float64Array(nLW * 3);
                for (let np = 0; np < 5; np++) {
                    nTmp.set(nSm);
                    for (let i = 0; i < nLW; i++) {
                        if (wStrength[i] <= 1e-4) continue;
                        const nb = adj[i];
                        if (!nb.length) continue;
                        const o = 3 * i;
                        let ax = nTmp[o], ay = nTmp[o + 1], az = nTmp[o + 2];
                        for (let k = 0; k < nb.length; k++) {
                            const j = 3 * nb[k];
                            ax += nTmp[j]; ay += nTmp[j + 1]; az += nTmp[j + 2];
                        }
                        const nl = Math.hypot(ax, ay, az) || 1;
                        const bf = 0.62 * Math.min(1, wStrength[i] * 1.25);
                        const bx = nTmp[o] * (1 - bf) + (ax / nl) * bf;
                        const by = nTmp[o + 1] * (1 - bf) + (ay / nl) * bf;
                        const bz = nTmp[o + 2] * (1 - bf) + (az / nl) * bf;
                        const bl = Math.hypot(bx, by, bz) || 1;
                        nSm[o] = bx / bl; nSm[o + 1] = by / bl; nSm[o + 2] = bz / bl;
                    }
                }
            }
            for (let i = 0; i < nLW; i++) {
                const st = wStrength[i];
                if (st <= 1e-4) continue;
                const o = 3 * i;
                const rnx = nSm[o], rny = nSm[o + 1], rnz = nSm[o + 2];
                const list = localW2V[i];
                const blend = Math.min(1, st * 1.4);
                for (let k = 0; k < list.length; k++) {
                    const v = 3 * list[k];
                    const bx = outNrm[v] * (1 - blend) + rnx * blend;
                    const by = outNrm[v + 1] * (1 - blend) + rny * blend;
                    const bz = outNrm[v + 2] * (1 - blend) + rnz * blend;
                    const bl = Math.hypot(bx, by, bz) || 1;
                    outNrm[v] = bx / bl; outNrm[v + 1] = by / bl; outNrm[v + 2] = bz / bl;
                }
            }
        }
    }

    return { jointAngles };
}
