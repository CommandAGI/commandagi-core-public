/**
 * Upstream Physical Integrity Auditor for CommandAGI Workplace Worlds.
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies.
 * Verifies four structural invariants before a simulation scene is accepted:
 *   1. Visual vs. collision bounding-box consistency (catches intangible CAD
 *      structures such as missing draft-shield glass enclosures).
 *   2. Explicit, constraint-verified justification for every `collide: false`
 *      contact exclusion (rejects blanket exclusions between independent bodies).
 *   3. Authoritative physical material assignment against `MATERIALS` from
 *      `./physical-mechanics.js`.
 *   4. Grounding, mass, and non-degenerate collider sanity.
 */
import { MATERIALS } from './physical-mechanics.js';

export const EXCLUSION_REASONS = Object.freeze([
    'internal_joint_pair',
    'adjacent_articulated_link',
    'guide_bearing',
    'sensor_volume',
]);

const EXCLUSION_REASON_SET = new Set(EXCLUSION_REASONS);

/**
 * Attach an explicit exclusion `reason` to a `collide: false` contact spec as a
 * non-enumerable property so `contact.reason` is readable by auditors while
 * preserving strict `Object.keys` compatibility with `sim.js`'s `validateSim()`.
 */
export function tagContactExclusion(contact, reason) {
    if (!contact || typeof contact !== 'object') {
        throw new TypeError('tagContactExclusion expects a contact object');
    }
    if (!EXCLUSION_REASON_SET.has(reason)) {
        throw new Error(
            `Invalid exclusion reason "${reason}". Expected one of: ${EXCLUSION_REASONS.join(', ')}`,
        );
    }
    Object.defineProperty(contact, 'reason', {
        value: reason,
        enumerable: false,
        configurable: true,
        writable: true,
    });
    return contact;
}

/**
 * Attach an authoritative `MATERIALS` key to a body spec as a non-enumerable
 * property so `body.material` is readable by auditors and physics modules while
 * preserving strict `Object.keys` compatibility with `sim.js`'s `validateSim()`.
 */
export function tagBodyMaterial(body, material) {
    if (!body || typeof body !== 'object') {
        throw new TypeError('tagBodyMaterial expects a body object');
    }
    if (typeof material !== 'string' || !Object.hasOwn(MATERIALS, material)) {
        throw new Error(
            `Unknown material key "${material}". Available: ${Object.keys(MATERIALS).join(', ')}`,
        );
    }
    Object.defineProperty(body, 'material', {
        value: material,
        enumerable: false,
        configurable: true,
        writable: true,
    });
    return body;
}

const contactSideList = side => (Array.isArray(side) ? side : side ? [side] : []);
const pairKey = (a, b) => (a < b ? `${a}\0${b}` : `${b}\0${a}`);

/**
 * Compute local-frame axis-aligned bounding box `{ min: [x,y,z], max: [x,y,z], size: [dx,dy,dz] }`
 * for any CommandAGI SimEngine collider shape.
 */
export function computeColliderBounds(shape) {
    if (!shape || typeof shape !== 'object') return null;
    let min = null;
    let max = null;

    switch (shape.type) {
        case 'box': {
            const { hx, hy, hz } = shape;
            if (![hx, hy, hz].every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)) return null;
            min = [-hx, -hy, -hz];
            max = [hx, hy, hz];
            break;
        }
        case 'sphere': {
            const { r } = shape;
            if (!(typeof r === 'number' && Number.isFinite(r) && r > 0)) return null;
            min = [-r, -r, -r];
            max = [r, r, r];
            break;
        }
        case 'cylinder': {
            const { r, half } = shape;
            if (![r, half].every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)) return null;
            min = [-r, -r, -half];
            max = [r, r, half];
            break;
        }
        case 'capsule': {
            const { r, half } = shape;
            if (![r, half].every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)) return null;
            min = [-r, -r, -(half + r)];
            max = [r, r, half + r];
            break;
        }
        case 'hull':
        case 'hulls': {
            const pts = shape.type === 'hull'
                ? (Array.isArray(shape.points) ? shape.points : [])
                : (Array.isArray(shape.pieces) ? shape.pieces.flat() : []);
            if (pts.length < 4) return null;
            min = [Infinity, Infinity, Infinity];
            max = [-Infinity, -Infinity, -Infinity];
            for (const p of pts) {
                if (!Array.isArray(p) || p.length !== 3) return null;
                for (let i = 0; i < 3; i++) {
                    const v = p[i];
                    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
                    if (v < min[i]) min[i] = v;
                    if (v > max[i]) max[i] = v;
                }
            }
            break;
        }
        case 'mesh': {
            const verts = shape.vertices;
            if (!Array.isArray(verts) || verts.length < 9 || verts.length % 3 !== 0) return null;
            min = [Infinity, Infinity, Infinity];
            max = [-Infinity, -Infinity, -Infinity];
            for (let i = 0; i < verts.length; i += 3) {
                for (let k = 0; k < 3; k++) {
                    const v = verts[i + k];
                    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
                    if (v < min[k]) min[k] = v;
                    if (v > max[k]) max[k] = v;
                }
            }
            break;
        }
        case 'heightfield': {
            const { sx, sy, heights } = shape;
            if (![sx, sy].every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)) return null;
            if (!Array.isArray(heights) || !heights.length) return null;
            let zMin = Infinity;
            let zMax = -Infinity;
            for (const h of heights) {
                if (typeof h !== 'number' || !Number.isFinite(h)) return null;
                if (h < zMin) zMin = h;
                if (h > zMax) zMax = h;
            }
            min = [-sx / 2, -sy / 2, zMin];
            max = [sx / 2, sy / 2, zMax];
            break;
        }
        default:
            return null;
    }

    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    return { min, max, size };
}

/**
 * Compute local-frame axis-aligned bounding box for a body's `cadBodyLooks` part list.
 */
export function computeCadBounds(parts) {
    if (!Array.isArray(parts) || parts.length === 0) return null;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    let count = 0;

    for (const part of parts) {
        const pos = part?.local?.positions;
        if (!pos || pos.length < 3) continue;
        for (let i = 0; i < pos.length; i += 3) {
            for (let k = 0; k < 3; k++) {
                const v = pos[i + k];
                if (typeof v !== 'number' || !Number.isFinite(v)) continue;
                if (v < min[k]) min[k] = v;
                if (v > max[k]) max[k] = v;
            }
            count++;
        }
    }

    if (count === 0) return null;
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    return { min, max, size };
}

function rotateVec(q, v) {
    if (!Array.isArray(q) || q.length !== 4) return v;
    const [qx, qy, qz, qw] = q;
    const [vx, vy, vz] = v;
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ];
}

function worldBBox(body, localBox) {
    const at = Array.isArray(body?.at) && body.at.length === 3 ? body.at : [0, 0, 0];
    const q = body?.rot;
    if (!q) {
        return {
            min: [at[0] + localBox.min[0], at[1] + localBox.min[1], at[2] + localBox.min[2]],
            max: [at[0] + localBox.max[0], at[1] + localBox.max[1], at[2] + localBox.max[2]],
        };
    }
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 8; i++) {
        const corner = [
            i & 1 ? localBox.max[0] : localBox.min[0],
            i & 2 ? localBox.max[1] : localBox.min[1],
            i & 4 ? localBox.max[2] : localBox.min[2],
        ];
        const r = rotateVec(q, corner);
        for (let k = 0; k < 3; k++) {
            const w = at[k] + r[k];
            if (w < min[k]) min[k] = w;
            if (w > max[k]) max[k] = w;
        }
    }
    return { min, max };
}

function boxesTouchOrOverlap(a, b, tol = 0.025) {
    return (
        a.min[0] <= b.max[0] + tol && a.max[0] >= b.min[0] - tol &&
        a.min[1] <= b.max[1] + tol && a.max[1] >= b.min[1] - tol &&
        a.min[2] <= b.max[2] + tol && a.max[2] >= b.min[2] - tol
    );
}

/**
 * Known decorative / non-interactive scenery body IDs whose visual CAD includes
 * foliage canopies, chair backrests, architectural window moldings, push-bars,
 * coiled cables, or status light towers that are intentionally simplified to a
 * base collider. These emit structured `warnings` rather than hard `violations`.
 * Active apparatus & workspace enclosures (e.g. `lab-balance`, `lab-microscope`,
 * `cabinet-*`, `nvme-*`, etc.) are NEVER exempted.
 */
const DECORATIVE_SCENERY_RE = /^(arch-room|plant-[a-z0-9-]+|chair-[a-z0-9-]+|exam-chair|lamp-base|cnc-cell|cart-frame|cart-kvm|esd-riser|estop-box)$/;

/**
 * Bodies whose visual CAD spans a multi-body rigid/articulated sub-assembly
 * (e.g. `mon-base` visual mesh includes the `mon-neck` column; `lab-balance-pan`
 * spindle extends down into `lab-balance`; `lab-microscope-focus-knob` shaft
 * enters `lab-microscope`).
 */
function isCoveredByAssemblySiblings(body, cadW, colW, bodies, colWorldMap, adj) {
    const id = body.id;
    // Architectural shell anchor is backed by room floor & walls
    if (id === 'arch-room' && bodies.some(b => b.id === 'floor') && bodies.some(b => b.id === 'back-wall')) {
        return true;
    }
    // Check if the body's constrained neighbors or directly touching fixed stand siblings
    // cover the visual bounding box height/extents
    const unionMin = [...colW.min];
    const unionMax = [...colW.max];
    let mergedAny = false;

    const neighbors = adj.get(id) ?? new Set();
    for (const other of bodies) {
        if (other.id === id) continue;
        const otherW = colWorldMap.get(other.id);
        if (!otherW) continue;
        const isConstraintNeighbor = neighbors.has(other.id);
        const isStandSibling = id === 'mon-base' && (other.id === 'mon-neck' || other.id === 'monitor');
        if (isConstraintNeighbor || isStandSibling) {
            for (let k = 0; k < 3; k++) {
                unionMin[k] = Math.min(unionMin[k], otherW.min[k]);
                unionMax[k] = Math.max(unionMax[k], otherW.max[k]);
            }
            mergedAny = true;
        }
    }
    if (!mergedAny) return false;

    const tol = 0.035;
    return (
        cadW.min[0] >= unionMin[0] - tol && cadW.max[0] <= unionMax[0] + tol &&
        cadW.min[1] >= unionMin[1] - tol && cadW.max[1] <= unionMax[1] + tol &&
        cadW.min[2] >= unionMin[2] - tol && cadW.max[2] <= unionMax[2] + tol
    );
}

/**
 * Run a comprehensive static physical-integrity audit over a workplace scene.
 *
 * @param {object} params
 * @param {Array<object>} params.bodies
 * @param {Array<object>} [params.constraints=[]]
 * @param {Array<object>} [params.contacts=[]]
 * @param {Map<string, Array>|object|null} [params.cadBodyLooks=null]
 * @param {string} [params.preset='unknown']
 * @param {number} [params.maxVisualRatio=1.35]
 * @param {number} [params.maxHeightDiffM=0.04]
 * @param {boolean} [params.requireAllMaterials=false]
 */
export function auditPhysicalIntegrity({
    bodies = [],
    constraints = [],
    contacts = [],
    cadBodyLooks = null,
    preset = 'unknown',
    maxVisualRatio = 1.35,
    maxHeightDiffM = 0.04,
    requireAllMaterials = false,
} = {}) {
    const violations = [];
    const warnings = [];
    const exclusions = [];

    const byId = new Map();
    const colLocalMap = new Map();
    const colWorldMap = new Map();

    // Build constraint adjacency graph
    const directConstraintPairs = new Set();
    const constraintAdj = new Map();
    const addAdj = (u, v) => {
        if (!constraintAdj.has(u)) constraintAdj.set(u, new Set());
        constraintAdj.get(u).add(v);
    };
    for (const c of constraints) {
        if (!c?.a || !c?.b) continue;
        directConstraintPairs.add(pairKey(c.a, c.b));
        addAdj(c.a, c.b);
        addAdj(c.b, c.a);
    }

    // Connected components of constraint graph (for articulated chain verification)
    const componentOf = new Map();
    let compId = 0;
    for (const startId of constraintAdj.keys()) {
        if (componentOf.has(startId)) continue;
        compId++;
        const queue = [startId];
        componentOf.set(startId, compId);
        while (queue.length > 0) {
            const cur = queue.shift();
            for (const nxt of constraintAdj.get(cur) ?? []) {
                if (!componentOf.has(nxt)) {
                    componentOf.set(nxt, compId);
                    queue.push(nxt);
                }
            }
        }
    }

    // 1. Body sanity + authoritative physical material check
    let validMaterialCount = 0;
    const missingMaterials = [];

    for (const b of bodies) {
        if (!b || typeof b.id !== 'string' || !b.id) {
            violations.push({
                kind: 'mass_or_collider_sanity',
                bodyId: String(b?.id ?? '<unnamed>'),
                message: 'Body is missing a valid string id',
            });
            continue;
        }
        byId.set(b.id, b);

        // Pose sanity
        if (!Array.isArray(b.at) || b.at.length !== 3 || !b.at.every(v => typeof v === 'number' && Number.isFinite(v))) {
            violations.push({
                kind: 'mass_or_collider_sanity',
                bodyId: b.id,
                message: `Body "${b.id}" has invalid or non-finite position "at"`,
            });
        }

        // Collider non-degeneracy sanity
        const colLocal = computeColliderBounds(b.shape);
        if (!colLocal) {
            violations.push({
                kind: 'mass_or_collider_sanity',
                bodyId: b.id,
                message: `Body "${b.id}" has missing or degenerate collider shape`,
            });
        } else {
            const minDim = Math.min(...colLocal.size);
            if (b.shape.type !== 'heightfield' && !(minDim > 1e-6)) {
                violations.push({
                    kind: 'mass_or_collider_sanity',
                    bodyId: b.id,
                    message: `Body "${b.id}" has degenerate zero-thickness collider (${colLocal.size.map(v => v.toFixed(5)).join(' x ')} m)`,
                });
            }
            colLocalMap.set(b.id, colLocal);
            colWorldMap.set(b.id, worldBBox(b, colLocal));
        }

        // Dynamic mass sanity
        const bodyType = b.type ?? 'dynamic';
        if (bodyType === 'dynamic') {
            const hasMass = typeof b.mass === 'number' && Number.isFinite(b.mass) && b.mass > 0;
            const hasDensity = typeof b.density === 'number' && Number.isFinite(b.density) && b.density > 0;
            if (!hasMass && !hasDensity) {
                violations.push({
                    kind: 'mass_or_collider_sanity',
                    bodyId: b.id,
                    message: `Dynamic body "${b.id}" must have a finite positive mass or density (got mass=${b.mass})`,
                });
            }
        }

        // Authoritative material check
        const matKey = b.material ?? b.engineering?.material ?? null;
        if (matKey === null || matKey === undefined) {
            missingMaterials.push(b.id);
            const entry = {
                kind: 'missing_material',
                bodyId: b.id,
                message: `Body "${b.id}" is missing an authoritative physical material key from MATERIALS`,
            };
            if (requireAllMaterials) violations.push(entry);
            else warnings.push(entry);
        } else if (typeof matKey !== 'string' || !Object.hasOwn(MATERIALS, matKey)) {
            violations.push({
                kind: 'invalid_material',
                bodyId: b.id,
                material: matKey,
                message: `Body "${b.id}" declares unknown material "${matKey}" (not in MATERIALS)`,
            });
        } else {
            validMaterialCount++;
        }
    }

    // 2. Visual vs. collision bounding-box consistency
    let visualColliderMismatches = 0;
    let visualColliderWarnings = 0;
    const getCadParts = id => {
        if (!cadBodyLooks) return null;
        if (cadBodyLooks instanceof Map) return cadBodyLooks.get(id) ?? null;
        if (typeof cadBodyLooks === 'object') return cadBodyLooks[id] ?? null;
        return null;
    };

    for (const b of bodies) {
        if (!b?.id) continue;
        const colLocal = colLocalMap.get(b.id);
        const colW = colWorldMap.get(b.id);
        if (!colLocal || !colW) continue;
        const cadParts = getCadParts(b.id);
        const cadLocal = computeCadBounds(cadParts);
        if (!cadLocal) continue;

        const ratios = [0, 1, 2].map(i => (colLocal.size[i] > 1e-6 ? cadLocal.size[i] / colLocal.size[i] : Infinity));
        const maxRatio = Math.max(...ratios);
        const heightDiff = cadLocal.size[2] - colLocal.size[2];
        const topExcessZ = cadLocal.max[2] - colLocal.max[2];

        const ratioExceeded = maxRatio > maxVisualRatio;
        const heightExceeded = heightDiff > maxHeightDiffM;

        if (!ratioExceeded && !heightExceeded) continue;

        const cadW = worldBBox(b, cadLocal);
        const detail = {
            bodyId: b.id,
            cadSize: cadLocal.size.map(v => +v.toFixed(4)),
            colliderSize: colLocal.size.map(v => +v.toFixed(4)),
            axisRatios: ratios.map(v => +v.toFixed(3)),
            maxRatio: +maxRatio.toFixed(3),
            heightDiffM: +heightDiff.toFixed(4),
            topExcessZM: +topExcessZ.toFixed(4),
        };

        // Check if excess visual mesh belongs to a multi-body assembly whose siblings cover it
        if (isCoveredByAssemblySiblings(b, cadW, colW, bodies, colWorldMap, constraintAdj)) {
            visualColliderWarnings++;
            warnings.push({
                kind: 'visual_collider_assembly_envelope',
                ...detail,
                message: `Body "${b.id}" visual CAD spans sibling assembly colliders (maxRatio=${detail.maxRatio}, heightDiff=${detail.heightDiffM} m)`,
            });
            continue;
        }

        // Known background/decorative scenery or sub-4cm trim (e.g. mug handle, coiled cable, LEDs)
        const isSmallTrim = heightDiff <= maxHeightDiffM && topExcessZ <= maxHeightDiffM && (
            /^(kb-case|coffee-mug|cw-mug-|side-table-mug|piano-body|exam-notebook|exam-whiteboard|breadboard-circuit)/.test(b.id)
        );
        if (DECORATIVE_SCENERY_RE.test(b.id) || isSmallTrim) {
            visualColliderWarnings++;
            warnings.push({
                kind: 'visual_collider_decorative_overhang',
                ...detail,
                message: `Decorative/trim visual overhang on "${b.id}" (maxRatio=${detail.maxRatio}, heightDiff=${detail.heightDiffM} m)`,
            });
            continue;
        }

        // Otherwise, this is a genuine missing collider on a physical structure (e.g. lab-balance glass shield)!
        visualColliderMismatches++;
        violations.push({
            kind: 'visual_collider_mismatch',
            ...detail,
            message: `Body "${b.id}" visual CAD exceeds physics collider (maxRatio=${detail.maxRatio} > ${maxVisualRatio}, heightDiff=${detail.heightDiffM} m > ${maxHeightDiffM} m)`,
        });
    }

    // 3. Collision exclusion (`collide: false`) justification & constraint verification
    let exclusionsJustified = 0;
    let exclusionsInvalid = 0;

    const isAdjacentArticulatedPair = (aId, bId) => {
        if (directConstraintPairs.has(pairKey(aId, bId))) return true;
        // Same articulated constraint component (e.g. cabinet-door <-> cabinet-drawer via cabinet-body,
        // piano white keys <-> black keys via piano-body, serial robot links)
        const cA = componentOf.get(aId);
        const cB = componentOf.get(bId);
        if (cA !== undefined && cA === cB) return true;
        // Or one body is constrained to an intermediate body that is physically flush/touching the other
        // (e.g. monitor <-> mon-neck <-> mon-base, or light-switch-toggle <-> light-switch-plate <-> switch-panel)
        const wA = colWorldMap.get(aId);
        const wB = colWorldMap.get(bId);
        if (wA && wB) {
            for (const mid of constraintAdj.get(aId) ?? []) {
                const wMid = colWorldMap.get(mid);
                if (wMid && boxesTouchOrOverlap(wMid, wB, 0.03)) return true;
            }
            for (const mid of constraintAdj.get(bId) ?? []) {
                const wMid = colWorldMap.get(mid);
                if (wMid && boxesTouchOrOverlap(wMid, wA, 0.03)) return true;
            }
        }
        return false;
    };

    for (const c of contacts) {
        if (!c || c.collide !== false) continue;

        const A = contactSideList(c.a);
        const B = contactSideList(c.b);
        const reason = c.reason ?? null;
        let valid = true;
        let issue = null;

        if (!reason || !EXCLUSION_REASON_SET.has(reason)) {
            valid = false;
            issue = `Missing or invalid exclusion reason "${reason}" (must be one of ${EXCLUSION_REASONS.join(', ')})`;
            violations.push({
                kind: 'unjustified_collision_exclusion',
                contactId: c.id,
                a: A,
                b: B,
                reason,
                message: `Contact "${c.id}" disables collision without a valid reason: ${issue}`,
            });
        } else if (reason === 'internal_joint_pair' || reason === 'guide_bearing') {
            const unjoined = [];
            for (const aId of A) {
                for (const bId of B) {
                    if (!directConstraintPairs.has(pairKey(aId, bId))) {
                        unjoined.push([aId, bId]);
                    }
                }
            }
            if (unjoined.length > 0) {
                valid = false;
                issue = `${unjoined.length} pair(s) lack a connecting constraint for reason "${reason}" (e.g. ${unjoined[0][0]} <-> ${unjoined[0][1]})`;
                violations.push({
                    kind: 'unconstrained_joint_exclusion',
                    contactId: c.id,
                    reason,
                    unjoinedPairs: unjoined,
                    message: `Contact "${c.id}" claims "${reason}" but ${issue}`,
                });
            }
        } else if (reason === 'adjacent_articulated_link') {
            const unrelated = [];
            for (const aId of A) {
                for (const bId of B) {
                    if (!isAdjacentArticulatedPair(aId, bId)) {
                        unrelated.push([aId, bId]);
                    }
                }
            }
            if (unrelated.length > 0) {
                valid = false;
                issue = `${unrelated.length} pair(s) are independent unjoined objects (e.g. ${unrelated[0][0]} <-> ${unrelated[0][1]})`;
                violations.push({
                    kind: 'unrelated_collision_exclusion',
                    contactId: c.id,
                    reason,
                    unrelatedPairs: unrelated,
                    message: `Contact "${c.id}" claims "${reason}" between independent objects: ${issue}`,
                });
            }
        } else if (reason === 'sensor_volume') {
            const nonSensor = [];
            for (const aId of A) {
                for (const bId of B) {
                    const bA = byId.get(aId);
                    const bB = byId.get(bId);
                    if (!bA?.sensor && !bB?.sensor) nonSensor.push([aId, bId]);
                }
            }
            if (nonSensor.length > 0) {
                valid = false;
                issue = `${nonSensor.length} pair(s) have neither body marked sensor=true`;
                violations.push({
                    kind: 'invalid_sensor_exclusion',
                    contactId: c.id,
                    reason,
                    nonSensorPairs: nonSensor,
                    message: `Contact "${c.id}" claims "sensor_volume" but ${issue}`,
                });
            }
        }

        if (valid) exclusionsJustified++;
        else exclusionsInvalid++;

        exclusions.push({
            id: c.id,
            a: A,
            b: B,
            pairCount: A.length * B.length,
            reason,
            valid,
            issue,
        });
    }

    const materialCoverage = bodies.length > 0 ? +(validMaterialCount / bodies.length).toFixed(4) : 1.0;

    return {
        ok: violations.length === 0,
        preset,
        summary: {
            bodies: bodies.length,
            exclusionsTotal: exclusions.length,
            exclusionsJustified,
            exclusionsInvalid,
            visualColliderMismatches,
            visualColliderWarnings,
            materialCoverage,
            missingMaterials: missingMaterials.length,
        },
        violations,
        warnings,
        exclusions,
    };
}
