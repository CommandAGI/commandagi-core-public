/**
 * Spherical embedding shell projection, orbit camera, picking and tooltip placement (pure; zero DOM dependencies).
 *
 * Projects graph nodes with real 3D embeddings close onto the surface of a unit sphere (default `depthSpread = 0.08`,
 * so `r ∈ [1 - depthSpread, 1 + depthSpread]`: mostly flat like the shape of the universe with subtle radial depth).
 * Nodes without a stored embedding receive a deterministic spherical embedding derived from their tokens and connected
 * neighbors, relaxed in tangent space on the unit sphere so related clusters sit together.
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const TAU = Math.PI * 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const DIM = 24;
const SLOTS = 4;
const TOKEN_SCRATCH = new Float32Array(DIM);
const BASIS_X = new Float32Array(DIM);
const BASIS_Y = new Float32Array(DIM);
const BASIS_Z = new Float32Array(DIM);
for (let d = 0; d < DIM; d++) {
    const a = (d + 0.5) / DIM * TAU;
    const b = ((d * 7 + 3) % DIM + 0.5) / DIM * Math.PI - Math.PI / 2;
    const cb = Math.cos(b);
    BASIS_X[d] = cb * Math.cos(a);
    BASIS_Y[d] = Math.sin(b);
    BASIS_Z[d] = cb * Math.sin(a);
}

/** FNV-1a 32-bit hash with avalanche mixing. */
function fnv1a(str, seed = 0) {
    let h = (0x811c9dc5 ^ (seed >>> 0)) >>> 0;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d) >>> 0;
    h ^= h >>> 12;
    return h >>> 0;
}

/** Deterministic PRNG (mulberry32). */
function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Deterministic unit vector from an integer seed. */
function seededUnitDir(seed) {
    const r = rng(seed);
    const u = r() * 2 - 1;
    const phi = r() * TAU;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    return [s * Math.cos(phi), u, s * Math.sin(phi)];
}

/** Tokenize node metadata fields into weighted terms for deterministic spherical embedding. */
function nodeTokens(node) {
    const parts = [];
    const push = (val, weight) => {
        if (!val || typeof val !== 'string')
            return;
        const words = val.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2);
        for (const w of words)
            parts.push([w, weight]);
    };
    push(node?.title, 1.4);
    push(node?.name, 1.3);
    push(node?.type, 1.2);
    push(node?.folder, 1.1);
    push(node?.entity, 1.2);
    push(node?.path, 0.9);
    if (!parts.length && node?.id)
        push(String(node.id), 1.0);
    return parts;
}

/** Project token signatures to a unit 3D vector via fixed seeded random-indexing axes (zero typed-array allocs). */
function tokenUnitDir(node, seed) {
    const tokens = nodeTokens(node);
    if (!tokens.length)
        return seededUnitDir(fnv1a(String(node?.id ?? ''), seed));
    TOKEN_SCRATCH.fill(0);
    for (const [word, weight] of tokens) {
        for (let j = 0; j < SLOTS; j++) {
            const h = fnv1a(word, (seed ^ (0x9e3779b9 * (j + 1))) >>> 0);
            TOKEN_SCRATCH[h % DIM] += (h & 0x10000) ? weight : -weight;
        }
    }
    let x = 0, y = 0, z = 0;
    for (let d = 0; d < DIM; d++) {
        const v = TOKEN_SCRATCH[d];
        if (!v)
            continue;
        x += v * BASIS_X[d];
        y += v * BASIS_Y[d];
        z += v * BASIS_Z[d];
    }
    const len = Math.hypot(x, y, z);
    if (len < 1e-6)
        return seededUnitDir(fnv1a(String(node?.id ?? ''), seed + 17));
    return [x / len, y / len, z / len];
}

/** Extract a finite 3D vector [x, y, z] from an embedding entry or node. */
function extractVec3(item) {
    if (!item)
        return null;
    const raw = Array.isArray(item) || ArrayBuffer.isView(item)
        ? item
        : item.position ?? item.pos ?? item.embedding ?? item.vector ?? null;
    if (!raw || raw.length < 3)
        return null;
    const x = Number(raw[0]), y = Number(raw[1]), z = Number(raw[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
        return null;
    return [x, y, z];
}

/** Build a lookup Map from address / fileId / id / path -> embedding point entry. */
function buildEmbeddingLookup(embeddingPoints) {
    const lookup = new Map();
    if (!embeddingPoints)
        return lookup;
    const put = (key, entry) => {
        if (typeof key === 'string' && key && !lookup.has(key))
            lookup.set(key, entry);
    };
    if (embeddingPoints instanceof Map) {
        for (const [k, v] of embeddingPoints.entries()) {
            put(String(k), v);
            if (v && typeof v === 'object' && !Array.isArray(v)) {
                put(v.address, v);
                put(v.fileId, v);
                put(v.id, v);
                put(v.path, v);
            }
        }
        return lookup;
    }
    const list = Array.isArray(embeddingPoints)
        ? embeddingPoints
        : Array.isArray(embeddingPoints.points) ? embeddingPoints.points : [];
    for (const p of list) {
        if (!p || typeof p !== 'object')
            continue;
        put(p.address, p);
        put(p.fileId, p);
        put(p.id, p);
        put(p.path, p);
    }
    return lookup;
}

/** Match a node to its embedding entry or inline position. */
function findEmbedding(node, lookup) {
    if (!node)
        return null;
    const keys = [node.address, node.fileId, node.id, node.path];
    for (const k of keys) {
        if (typeof k === 'string' && k && lookup.has(k)) {
            const entry = lookup.get(k);
            const vec = extractVec3(entry);
            if (vec)
                return { vec, entry };
        }
    }
    const inline = extractVec3(node);
    if (inline)
        return { vec: inline, entry: node };
    return null;
}

/** Normalize an edge list (objects `{ from, to }` or index pairs `[a, b]`) into `[a, b]` index pairs. */
function resolveEdges(nodes, edges) {
    if (!Array.isArray(edges) || !edges.length)
        return [];
    const index = new Map();
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n?.id != null)
            index.set(n.id, i);
        if (n?.address != null && !index.has(n.address))
            index.set(n.address, i);
    }
    const out = [];
    for (const e of edges) {
        let a = -1, b = -1;
        if (Array.isArray(e)) {
            a = typeof e[0] === 'number' ? e[0] : (index.get(e[0]) ?? -1);
            b = typeof e[1] === 'number' ? e[1] : (index.get(e[1]) ?? -1);
        } else if (e && typeof e === 'object') {
            a = typeof e.from === 'number' ? e.from : (index.get(e.from) ?? -1);
            b = typeof e.to === 'number' ? e.to : (index.get(e.to) ?? -1);
        }
        if (a >= 0 && b >= 0 && a < nodes.length && b < nodes.length && a !== b)
            out.push([a, b]);
    }
    return out;
}

/**
 * Project graph nodes and optional 3D embeddings close onto the surface of a unit sphere.
 *
 * Returns `{ positions: Float32Array(3*n), unitDirs: Float32Array(3*n), radii: Float32Array(n), embeddedCount, inferredCount }`.
 */
export function projectToSphereShell(nodes, edges = [], embeddingPoints = null, opts = {}) {
    const list = Array.isArray(nodes) ? nodes : [];
    const n = list.length;
    const rawSpread = opts.depthSpread === undefined ? 0.08 : Number(opts.depthSpread);
    const depthSpread = Number.isFinite(rawSpread) ? clamp(rawSpread, 0, 0.45) : 0.08;
    const seed = Number.isFinite(opts.seed) ? (opts.seed >>> 0) : 7;
    const relaxSteps = Number.isFinite(opts.relaxSteps) ? Math.max(0, Math.min(120, Math.round(opts.relaxSteps))) : 24;

    const positions = new Float32Array(n * 3);
    const unitDirs = new Float32Array(n * 3);
    const radii = new Float32Array(n);
    if (!n)
        return { positions, unitDirs, radii, embeddedCount: 0, inferredCount: 0 };

    const lookup = buildEmbeddingLookup(embeddingPoints);
    const pairs = resolveEdges(list, edges);
    const fastMode = Boolean(opts.fast) || n > 2048;
    const effectiveRelax = fastMode ? 0 : relaxSteps;

    // Compact CSR undirected adjacency (zero per-node JS arrays).
    const degree = new Uint32Array(n);
    for (let p = 0; p < pairs.length; p++) {
        const pair = pairs[p];
        degree[pair[0]]++;
        degree[pair[1]]++;
    }
    const adjOffsets = new Uint32Array(n + 1);
    let maxDeg = 1;
    for (let i = 0; i < n; i++) {
        if (degree[i] > maxDeg)
            maxDeg = degree[i];
        adjOffsets[i + 1] = adjOffsets[i] + degree[i];
    }
    const adjTargets = new Uint32Array(adjOffsets[n]);
    const adjCursor = new Uint32Array(adjOffsets);
    for (let p = 0; p < pairs.length; p++) {
        const a = pairs[p][0], b = pairs[p][1];
        adjTargets[adjCursor[a]++] = b;
        adjTargets[adjCursor[b]++] = a;
    }

    const isEmbedded = new Uint8Array(n);
    const rawMags = new Float32Array(n);
    const clusterOffsets = new Float32Array(n);
    let embeddedCount = 0;
    let inferredCount = 0;
    let minMag = Infinity, maxMag = -Infinity;

    // Pass 1: Place embedded nodes onto the unit sphere; record raw magnitudes & cluster offsets.
    for (let i = 0; i < n; i++) {
        const node = list[i];
        const found = findEmbedding(node, lookup);
        const clusterKey = found?.entry?.cluster ?? node?.cluster ?? node?.type ?? '';
        clusterOffsets[i] = clusterKey ? (((fnv1a(String(clusterKey), seed + 101) % 1000) / 1000) * 2 - 1) : 0;
        if (found) {
            const [vx, vy, vz] = found.vec;
            const len = Math.hypot(vx, vy, vz);
            const dir = len > 1e-6 ? [vx / len, vy / len, vz / len] : seededUnitDir(fnv1a(String(node?.id ?? i), seed));
            unitDirs[3 * i] = dir[0];
            unitDirs[3 * i + 1] = dir[1];
            unitDirs[3 * i + 2] = dir[2];
            isEmbedded[i] = 1;
            rawMags[i] = len;
            if (len < minMag) minMag = len;
            if (len > maxMag) maxMag = len;
            embeddedCount++;
        } else {
            inferredCount++;
        }
    }

    // Pass 2: Seed inferred nodes from embedded neighbors (when present), Fibonacci golden spiral (fast O(N) mode), or FNV-1a token directions.
    const seedAngle = ((seed * 2654435761) >>> 0) / 4294967296 * TAU;
    for (let i = 0; i < n; i++) {
        if (isEmbedded[i])
            continue;
        let sx = 0, sy = 0, sz = 0, cnt = 0;
        for (let k = adjOffsets[i], end = adjOffsets[i + 1]; k < end; k++) {
            const nb = adjTargets[k];
            if (isEmbedded[nb]) {
                sx += unitDirs[3 * nb];
                sy += unitDirs[3 * nb + 1];
                sz += unitDirs[3 * nb + 2];
                cnt++;
            }
        }
        let dir;
        if (cnt > 0) {
            const len = Math.hypot(sx, sy, sz);
            const base = len > 1e-6 ? [sx / len, sy / len, sz / len] : (fastMode ? seededUnitDir(fnv1a(String(list[i]?.id ?? i), seed)) : tokenUnitDir(list[i], seed));
            // Deterministic tangent jitter so multiple nodes sharing the same embedded neighbors separate cleanly.
            const jit = seededUnitDir(fnv1a(String(list[i]?.id ?? i), seed + 313));
            const dot = jit[0] * base[0] + jit[1] * base[1] + jit[2] * base[2];
            const tx = jit[0] - dot * base[0], ty = jit[1] - dot * base[1], tz = jit[2] - dot * base[2];
            const tLen = Math.hypot(tx, ty, tz) || 1;
            const amt = 0.14;
            const gx = base[0] + (tx / tLen) * amt, gy = base[1] + (ty / tLen) * amt, gz = base[2] + (tz / tLen) * amt;
            const gLen = Math.hypot(gx, gy, gz) || 1;
            dir = [gx / gLen, gy / gLen, gz / gLen];
        } else if (fastMode) {
            // O(N) deterministic golden-spiral cluster patch seeding (zero regex/array allocations).
            const yy = 1 - ((i + 0.5) / n) * 2;
            const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
            const th = i * GOLDEN_ANGLE + seedAngle + clusterOffsets[i] * 1.4;
            dir = [rr * Math.cos(th), yy, rr * Math.sin(th)];
        } else {
            dir = tokenUnitDir(list[i], seed);
        }
        unitDirs[3 * i] = dir[0];
        unitDirs[3 * i + 1] = dir[1];
        unitDirs[3 * i + 2] = dir[2];
    }

    // Pass 3: Fast tangent-space relaxation on the unit sphere (skipped in O(N) fast mode where incremental refinement runs off-critical-path).
    if (n > 1 && effectiveRelax > 0 && inferredCount > 0) {
        const force = new Float32Array(n * 3);
        const idealArc = Math.min(0.65, 2.2 / Math.sqrt(n));
        const repelStrength = Math.min(0.22, 1.4 / Math.max(4, n));
        const sampleCap = n > 240 ? 48 : n;
        for (let step = 0; step < effectiveRelax; step++) {
            const cool = 1 - step / (effectiveRelax + 2);
            const lr = 0.28 * cool;
            force.fill(0);

            // Angular repulsion (all-pairs for n <= 240, deterministic strided sample for larger graphs).
            const stride = n > 240 ? Math.max(1, Math.floor(n / sampleCap)) : 1;
            for (let i = 0; i < n; i++) {
                if (isEmbedded[i])
                    continue;
                const ix = unitDirs[3 * i], iy = unitDirs[3 * i + 1], iz = unitDirs[3 * i + 2];
                const start = n > 240 ? (i + step * 7) % stride : 0;
                for (let j = start; j < n; j += stride) {
                    if (j === i)
                        continue;
                    let dx = ix - unitDirs[3 * j], dy = iy - unitDirs[3 * j + 1], dz = iz - unitDirs[3 * j + 2];
                    let d2 = dx * dx + dy * dy + dz * dz;
                    if (d2 < 1e-5) {
                        const push = seededUnitDir(fnv1a(`${i}:${j}`, seed + step));
                        dx = push[0] * 0.05; dy = push[1] * 0.05; dz = push[2] * 0.05;
                        d2 = 0.0025;
                    }
                    const f = repelStrength / (d2 + 0.04);
                    force[3 * i] += dx * f;
                    force[3 * i + 1] += dy * f;
                    force[3 * i + 2] += dz * f;
                }
            }

            // Neighbor attraction along edges toward ideal spherical chord distance.
            for (const [a, b] of pairs) {
                const dx = unitDirs[3 * b] - unitDirs[3 * a];
                const dy = unitDirs[3 * b + 1] - unitDirs[3 * a + 1];
                const dz = unitDirs[3 * b + 2] - unitDirs[3 * a + 2];
                const d = Math.hypot(dx, dy, dz) || 1e-4;
                const pull = (d - idealArc) * 0.35 / d;
                if (!isEmbedded[a]) {
                    const wa = 1 / Math.sqrt(Math.max(1, degree[a]));
                    force[3 * a] += dx * pull * wa;
                    force[3 * a + 1] += dy * pull * wa;
                    force[3 * a + 2] += dz * pull * wa;
                }
                if (!isEmbedded[b]) {
                    const wb = 1 / Math.sqrt(Math.max(1, degree[b]));
                    force[3 * b] -= dx * pull * wb;
                    force[3 * b + 1] -= dy * pull * wb;
                    force[3 * b + 2] -= dz * pull * wb;
                }
            }

            // Project force into tangent plane at each inferred node and re-normalize onto unit sphere.
            for (let i = 0; i < n; i++) {
                if (isEmbedded[i])
                    continue;
                const ix = unitDirs[3 * i], iy = unitDirs[3 * i + 1], iz = unitDirs[3 * i + 2];
                let fx = force[3 * i], fy = force[3 * i + 1], fz = force[3 * i + 2];
                const dot = fx * ix + fy * iy + fz * iz;
                fx -= dot * ix;
                fy -= dot * iy;
                fz -= dot * iz;
                const fm = Math.hypot(fx, fy, fz);
                const maxStep = 0.35 * cool;
                const sc = fm > maxStep ? maxStep / fm : lr;
                const nx = ix + fx * sc, ny = iy + fy * sc, nz = iz + fz * sc;
                const nl = Math.hypot(nx, ny, nz) || 1;
                unitDirs[3 * i] = nx / nl;
                unitDirs[3 * i + 1] = ny / nl;
                unitDirs[3 * i + 2] = nz / nl;
            }
        }
    }

    // Pass 4: Compute radial shell depths in [1 - depthSpread, 1 + depthSpread] and final 3D positions.
    const magSpan = maxMag > minMag + 1e-6 ? maxMag - minMag : 0;
    for (let i = 0; i < n; i++) {
        // Degree centrality in [-1, 1]: well-connected hubs sit slightly outward on the shell.
        const degNorm = Math.log1p(degree[i]) / Math.log1p(maxDeg);
        const degTerm = degNorm * 2 - 1;
        // Embedding magnitude or deterministic subtle node hash in [-1, 1].
        let detailTerm;
        if (isEmbedded[i] && magSpan > 0)
            detailTerm = ((rawMags[i] - minMag) / magSpan) * 2 - 1;
        else
            detailTerm = (((fnv1a(String(list[i]?.id ?? i), seed + 997) % 1000) / 1000) * 2 - 1);
        const combined = clamp(degTerm * 0.45 + detailTerm * 0.35 + clusterOffsets[i] * 0.2, -1, 1);
        const r = 1 + combined * depthSpread;
        radii[i] = r;
        positions[3 * i] = unitDirs[3 * i] * r;
        positions[3 * i + 1] = unitDirs[3 * i + 1] * r;
        positions[3 * i + 2] = unitDirs[3 * i + 2] * r;
    }

    return { positions, unitDirs, radii, embeddedCount, inferredCount };
}

/** Create a spherical orbit camera with smooth zero-overshoot damping and zoom rest stack. */
export function createSphereCamera({ yaw = 0.45, pitch = 0.22, distance = 2.65, target = [0, 0, 0] } = {}) {
    const t = [Number(target[0]) || 0, Number(target[1]) || 0, Number(target[2]) || 0];
    const p = clamp(Number(pitch) || 0, -1.35, 1.35);
    const y = Number(yaw) || 0;
    const d = clamp(Number(distance) || 2.65, 0.35, 6);
    return {
        yaw: y,
        pitch: p,
        distance: d,
        target: [...t],
        goalYaw: y,
        goalPitch: p,
        goalDistance: d,
        goalTarget: [...t],
        rest: [],
        zoomedId: null,
        dragging: false,
        lastTouched: 0,
    };
}

/** Orbit smoothly around the spherical space from pointer drag deltas (CSS px). */
export function panSphereCamera(cam, dx, dy, sensitivity = 0.006) {
    cam.yaw -= dx * sensitivity;
    cam.goalYaw = cam.yaw;
    cam.pitch = clamp(cam.pitch + dy * sensitivity, -1.35, 1.35);
    cam.goalPitch = cam.pitch;
    return cam;
}

/** Zoom the camera smoothly by a multiplicative factor (`< 1` zooms in, `> 1` zooms out). */
export function zoomSphereCamera(cam, factor, { min = 0.55, max = 4.2 } = {}) {
    if (!Number.isFinite(factor) || factor <= 0)
        return cam;
    cam.goalDistance = clamp(cam.goalDistance * factor, min, max);
    return cam;
}

/** Shortest angular difference from angle a to angle b in (-PI, PI]. */
function shortestAngleDelta(a, b) {
    let d = ((b - a + Math.PI) % TAU + TAU) % TAU - Math.PI;
    return d;
}

/**
 * Step the camera with zero-overshoot exponential damping `1 - Math.exp(-dt / 0.28)` and optional idle auto-rotate.
 * Returns `{ moving, turning }`.
 */
export function stepSphereCamera(cam, dt, { still = false, autoRotate = false, idleMs = 3500, now = 0, turnSpeed = 0.1 } = {}) {
    const safeDt = Math.max(0, Math.min(0.1, Number(dt) || 0));
    const k = still ? 1 : (safeDt > 0 ? 1 - Math.exp(-safeDt / 0.28) : 0);

    const dDist = cam.goalDistance - cam.distance;
    const dTx = cam.goalTarget[0] - cam.target[0];
    const dTy = cam.goalTarget[1] - cam.target[1];
    const dTz = cam.goalTarget[2] - cam.target[2];
    const dYaw = shortestAngleDelta(cam.yaw, cam.goalYaw);
    const dPitch = cam.goalPitch - cam.pitch;

    const moving = Math.abs(dDist) > 1e-4
        || Math.hypot(dTx, dTy, dTz) > 1e-4
        || Math.abs(dYaw) > 1e-4
        || Math.abs(dPitch) > 1e-4;

    if (moving && k > 0) {
        if (k >= 1) {
            cam.distance = cam.goalDistance;
            cam.target[0] = cam.goalTarget[0];
            cam.target[1] = cam.goalTarget[1];
            cam.target[2] = cam.goalTarget[2];
            cam.yaw = cam.goalYaw;
            cam.pitch = cam.goalPitch;
        } else {
            cam.distance += dDist * k;
            cam.target[0] += dTx * k;
            cam.target[1] += dTy * k;
            cam.target[2] += dTz * k;
            cam.yaw += dYaw * k;
            cam.pitch += dPitch * k;
        }
    }

    const turning = !still && autoRotate && !cam.dragging && !cam.zoomedId && (now - (cam.lastTouched || 0)) >= idleMs;
    if (turning && safeDt > 0) {
        const delta = turnSpeed * safeDt;
        cam.yaw += delta;
        cam.goalYaw += delta;
    }

    return { moving, turning };
}

/**
 * Fly the camera close to a 3D node position, saving the prior view on `cam.rest` so `unzoomSphereCamera` restores it.
 */
export function focusSphereNode(cam, pos3, { zoomDistance = 1.15, id = null } = {}) {
    if (!pos3 || pos3.length < 3)
        return cam;
    cam.rest.push({
        yaw: cam.goalYaw,
        pitch: cam.goalPitch,
        distance: cam.goalDistance,
        target: [cam.goalTarget[0], cam.goalTarget[1], cam.goalTarget[2]],
        zoomedId: cam.zoomedId,
    });
    const x = Number(pos3[0]) || 0, y = Number(pos3[1]) || 0, z = Number(pos3[2]) || 0;
    cam.goalTarget = [x, y, z];
    cam.goalDistance = clamp(Number(zoomDistance) || 1.15, 0.55, 4.2);
    const r = Math.hypot(x, y, z);
    if (r > 1e-5) {
        cam.goalYaw = Math.atan2(x, z);
        cam.goalPitch = clamp(Math.asin(clamp(y / r, -1, 1)), -1.35, 1.35);
    }
    cam.zoomedId = id;
    return cam;
}

/** Restore the prior view saved by `focusSphereNode`. Returns true if a saved view was restored. */
export function unzoomSphereCamera(cam) {
    if (!cam.rest?.length) {
        cam.zoomedId = null;
        return false;
    }
    const prev = cam.rest.pop();
    cam.goalYaw = prev.yaw;
    cam.goalPitch = prev.pitch;
    cam.goalDistance = prev.distance;
    cam.goalTarget = [prev.target[0], prev.target[1], prev.target[2]];
    cam.zoomedId = prev.zoomedId ?? null;
    return true;
}

/** Compute the camera basis vectors once per frame for fast batch projection. */
export function cameraBasis(cam) {
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw);
    const rx = cp * sy, ry = sp, rz = cp * cy;
    const tx = cam.target[0], ty = cam.target[1], tz = cam.target[2];
    const ex = tx + cam.distance * rx;
    const ey = ty + cam.distance * ry;
    const ez = tz + cam.distance * rz;
    // Camera looks from eye toward target: forward = -radial.
    const fx = -rx, fy = -ry, fz = -rz;
    // Right = normalize(cross(fwd, [0, 1, 0])) = [cy, 0, -sy].
    const rtx = cy, rty = 0, rtz = -sy;
    // Up = cross(right, fwd) = [-sp*sy, cp, -sp*cy].
    const ux = -sp * sy, uy = cp, uz = -sp * cy;
    return { ex, ey, ez, rx, ry, rz, fx, fy, fz, rtx, rty, rtz, ux, uy, uz };
}

/**
 * Project a 3D world point `(x, y, z)` into canvas CSS pixels with Exocortex-style view-offset inset support.
 * Returns `{ x, y, depth, ndcZ, scale, facing, visible }`.
 */
export function projectSpherePoint(x, y, z, cam, width, height, { fov = 34, insetRight = 0, insetBottom = 0, basis = null } = {}) {
    const b = basis ?? cameraBasis(cam);
    const vx = x - b.ex, vy = y - b.ey, vz = z - b.ez;
    const depth = vx * b.fx + vy * b.fy + vz * b.fz;
    if (depth < 0.05)
        return { x: 0, y: 0, depth, ndcZ: 1, scale: 0, facing: -1, visible: false };
    const cx = vx * b.rtx + vy * b.rty + vz * b.rtz;
    const cy = vx * b.ux + vy * b.uy + vz * b.uz;
    const f = (height / 2) / Math.tan((fov * Math.PI) / 360);
    const centerX = (width - insetRight) / 2;
    const centerY = (height - insetBottom) / 2;
    const sx = centerX + (cx / depth) * f;
    const sy = centerY - (cy / depth) * f;
    const scale = f / depth;
    const ndcZ = clamp((depth - 0.05) / 19.95, 0, 1);
    const len = Math.hypot(x, y, z);
    // Facing > 0 means the point sits on the front hemisphere facing the camera.
    const facing = len > 1e-6 ? (x * b.rx + y * b.ry + z * b.rz) / len : 1;
    const visible = sx >= -40 && sx <= width + 40 && sy >= -40 && sy <= height + 40;
    return { x: sx, y: sy, depth, ndcZ, scale, facing, visible };
}

/**
 * Return all visible points within `radius` CSS px of `(x, y)`, sorted nearest-first with front-hemisphere preference.
 */
export function pickNearbyPoints(projected, x, y, radius = 16) {
    const r2 = radius * radius;
    const hits = [];
    for (let i = 0; i < projected.length; i++) {
        const p = projected[i];
        if (!p || !p.visible)
            continue;
        const dx = p.x - x, dy = p.y - y;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r2) {
            const dist = Math.sqrt(d2);
            const frontBias = (p.facing ?? 1) < 0 ? 1.5 : 0;
            hits.push({ ...p, index: p.index ?? i, dist, score: dist + frontBias });
        }
    }
    hits.sort((a, b) => a.score - b.score || a.dist - b.dist || a.depth - b.depth);
    return hits;
}

/**
 * 4-quadrant collision-avoiding tooltip placement (Exocortex `placeTips` algorithm).
 *
 * For each tooltip `{ id, anchorX, anchorY, width, height, visible }`, tries `['right', 'left', 'below', 'above']`,
 * picks the first fitting inside `bounds` (`{ left, top, right, bottom }`) without overlapping previously placed
 * tooltips, and falls back cleanly. Returns `[{ id, x, y, side, visible }]`.
 */
export function placeTooltips(items, bounds, { gap = 16 } = {}) {
    const L = bounds?.left ?? 0;
    const T = bounds?.top ?? 0;
    const R = bounds?.right ?? 800;
    const B = bounds?.bottom ?? 600;
    const G = gap;
    const taken = [];
    const clear = (x, y, w, h) => !taken.some(([a, b, c, d]) => x < c && x + w > a && y < d && y + h > b);
    const out = [];

    for (const item of items) {
        const w = Math.max(0, Number(item.width) || 0);
        const h = Math.max(0, Number(item.height) || 0);
        const ax = Number(item.anchorX), ay = Number(item.anchorY);
        if (item.visible === false || !Number.isFinite(ax) || !Number.isFinite(ay) || ax < L || ax > R || ay < T || ay > B) {
            out.push({ id: item.id, x: 0, y: 0, side: 'right', visible: false });
            continue;
        }
        const cy = clamp(ay - 22, T, Math.max(T, B - h));
        const cx = clamp(ax - w / 2, L, Math.max(L, R - w));
        const ways = [
            ['right', ax + G, cy],
            ['left', ax - G - w, cy],
            ['below', cx, ay + G],
            ['above', cx, ay - G - h],
        ];
        const fit = ways.filter(([, x, y]) => x >= L && y >= T && x + w <= R && y + h <= B);
        const chosen = fit.find(([, x, y]) => clear(x, y, w, h))
            ?? fit[0]
            ?? ['below', cx, clamp(ay + G, T, Math.max(T, B - h))];
        const [side, x, y] = chosen;
        taken.push([x, y, x + w, y + h]);
        out.push({ id: item.id, x: Math.round(x), y: Math.round(y), side, visible: true });
    }
    return out;
}

/**
 * Greedy non-overlapping 2D label decimation sorted by front-facing hemisphere + degree + proximity,
 * always keeping `forced` indices (hovered, selected, pinned). Returns a Set of kept indices.
 */
export function decimateSphereLabels(candidates, { forced = [], max = 120, padX = 6, padY = 2 } = {}) {
    const forcedSet = new Set(forced.filter(i => i >= 0));
    const kept = new Set();
    const taken = [];
    const byIndex = new Map();
    for (const c of candidates)
        byIndex.set(c.i, c);

    const overlaps = (x, y, w, h) => {
        const x0 = x - padX, y0 = y - h / 2 - padY, x1 = x + w + padX, y1 = y + h / 2 + padY;
        return taken.some(([a, b, c, d]) => x0 < c && x1 > a && y0 < d && y1 > b);
    };
    const take = c => {
        kept.add(c.i);
        taken.push([c.x, c.y - c.h / 2, c.x + c.w, c.y + c.h / 2]);
    };

    for (const i of forcedSet) {
        const c = byIndex.get(i);
        if (c)
            take(c);
    }

    const rest = candidates.filter(c => !forcedSet.has(c.i));
    rest.sort((a, b) => {
        const fa = (a.facing ?? 1) >= 0 ? 1 : 0;
        const fb = (b.facing ?? 1) >= 0 ? 1 : 0;
        if (fa !== fb)
            return fb - fa;
        const sa = (a.degree ?? a.rank ?? 0) * 12 + (a.facing ?? 0) * 40 - (a.depth ?? 0) * 8;
        const sb = (b.degree ?? b.rank ?? 0) * 12 + (b.facing ?? 0) * 40 - (b.depth ?? 0) * 8;
        return sb - sa;
    });

    for (const c of rest) {
        if (kept.size >= max)
            break;
        if (!overlaps(c.x, c.y, c.w, c.h))
            take(c);
    }
    return kept;
}
