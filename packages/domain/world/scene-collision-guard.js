/**
 * Fail-closed visual-to-physics collider parity guard and swept centerline
 * segment vs. AABB collision auditor for simulation scenes.
 *
 * Pure, zero-dependency domain module:
 * - Prevents phantom visual furniture/props from being rendered without
 *   matching physics colliders (`PhantomPropCollisionError`).
 * - Enforces active collision bitmasks (`contype >= 1` and `conaffinity >= 1`
 *   for world obstacles so body geoms with `contype=1, conaffinity=0` collide).
 * - Checks swept centerline segments (`pA -> pB`) against obstacle AABBs so
 *   thin tabletop slabs are never missed by body-origin point checks.
 */

export const DEFAULT_MAX_PARITY_DRIFT_M = 0.002; // 2 mm

export class PhantomPropCollisionError extends Error {
    constructor(message, violations = []) {
        super(message);
        this.name = 'PhantomPropCollisionError';
        this.violations = violations;
    }
}

/**
 * Verify that every visual prop has a matching physics collider with active
 * bitmasks (`contype >= 1`, `conaffinity >= 1`) and pose/size drift within
 * `maxDriftM` (default 2 mm). Throws `PhantomPropCollisionError` on any mismatch.
 *
 * @param {Array<{ id: string, pos: [number, number, number], halfSize: [number, number, number] }>} visualProps
 * @param {Array<{ id: string, pos: [number, number, number], halfSize: [number, number, number], contype?: number, conaffinity?: number }>} physicsColliders
 * @param {{ maxDriftM?: number }} [options]
 * @returns {{ ok: true, checked: number }}
 */
export function verifyVisualPhysicsParity(visualProps, physicsColliders, options = {}) {
    const maxDriftM = Number.isFinite(options?.maxDriftM) ? options.maxDriftM : DEFAULT_MAX_PARITY_DRIFT_M;
    const byId = new Map();
    for (const c of (physicsColliders || [])) {
        if (c && c.id)
            byId.set(c.id, c);
    }

    const violations = [];
    for (const prop of (visualProps || [])) {
        const col = byId.get(prop.id);
        if (!col) {
            violations.push({ id: prop.id, reason: 'missing_physics_collider' });
            continue;
        }
        const contype = col.contype ?? 1;
        const conaffinity = col.conaffinity ?? 1;
        if (!(contype >= 1 && conaffinity >= 1)) {
            violations.push({ id: prop.id, reason: 'disabled_collision_bitmask', contype, conaffinity });
            continue;
        }
        let maxPosDrift = 0;
        let maxSizeDrift = 0;
        for (let k = 0; k < 3; k++) {
            maxPosDrift = Math.max(maxPosDrift, Math.abs((Number(prop.pos?.[k]) || 0) - (Number(col.pos?.[k]) || 0)));
            maxSizeDrift = Math.max(maxSizeDrift, Math.abs((Number(prop.halfSize?.[k]) || 0) - (Number(col.halfSize?.[k]) || 0)));
        }
        if (maxPosDrift > maxDriftM || maxSizeDrift > maxDriftM) {
            violations.push({ id: prop.id, reason: 'pose_or_size_drift', maxPosDrift, maxSizeDrift, maxDriftM });
        }
    }

    if (violations.length > 0) {
        throw new PhantomPropCollisionError(
            `Visual/physics collider parity failed (${violations.length} violation(s)): ${violations.map(v => `${v.id}:${v.reason}`).join(', ')}`,
            violations,
        );
    }
    return { ok: true, checked: (visualProps || []).length };
}

/**
 * Slab-method intersection test between a 3D line segment `pA -> pB` (such as
 * a body centerline or swept step segment) and an axis-aligned bounding box
 * centered at `box.pos` with half-extents `box.halfSize`.
 *
 * Catches thin-tabletop pass-throughs even when both `pA` and `pB` lie outside
 * the slab.
 *
 * @param {[number, number, number]} pA
 * @param {[number, number, number]} pB
 * @param {{ pos: [number, number, number], halfSize: [number, number, number] }} box
 * @param {number} [radius]
 * @returns {boolean}
 */
export function segmentIntersectsAabb(pA, pB, box, radius = 0) {
    const r = Math.max(0, Number(radius) || 0);
    let tMin = 0;
    let tMax = 1;
    for (let k = 0; k < 3; k++) {
        const a = Number(pA[k]) || 0;
        const d = (Number(pB[k]) || 0) - a;
        const bMin = (Number(box.pos[k]) || 0) - Math.abs(Number(box.halfSize[k]) || 0) - r;
        const bMax = (Number(box.pos[k]) || 0) + Math.abs(Number(box.halfSize[k]) || 0) + r;
        if (Math.abs(d) < 1e-12) {
            if (a < bMin || a > bMax)
                return false;
        }
        else {
            let t1 = (bMin - a) / d;
            let t2 = (bMax - a) / d;
            if (t1 > t2) {
                const tmp = t1;
                t1 = t2;
                t2 = tmp;
            }
            tMin = Math.max(tMin, t1);
            tMax = Math.min(tMax, t2);
            if (tMin > tMax)
                return false;
        }
    }
    return true;
}
