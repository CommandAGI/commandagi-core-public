/**
 * Unified Bidirectional Multiphysics Co-Simulation Coupler (`MultiphysicsCoupler`)
 * for CommandAGI's `SimEngine.step()`.
 *
 * Pure ES module — zero DOM, zero external npm dependencies, deterministic, strict SI units
 * (m, kg, s, N, Pa, J, W, K, A, V, Ohm, Hz, rad, Pa·s).
 *
 * Exchanges REAL physical forces, impulses, displacements, heat, viscosity, friction,
 * and electromechanical currents across all coupled domains with iterative Gauss-Seidel
 * relaxation and strict discrete passivity verification:
 *   1. Volumetric Soft Tissue / Elastomer (`VolumetricSoftTissueBody` + `buildSoftTissuePad`):
 *      - 3D conforming tetrahedral mesh with Smith et al. (2018) Stable Neo-Hookean elasticity
 *        Psi(F) = (mu/2)(I_C - 3) - mu(J - 1) + (lambda/2)(J - 1)^2
 *      - Kelvin-Voigt viscoelastic strain-rate dissipation P_visc : F_dot >= 0 (exact hysteresis heat)
 *      - Layered per-tetrahedron materials ('muscle' with live active-tension stiffening
 *        E_eff = E_0 * (1 + beta_act * a), 'adipose', 'skin', 'silicone_elastomer', 'foam_cushion')
 *      - Inner boundary anchored to host rigid body SE(3) pose with equal-and-opposite bone reaction wrench
 *      - Outer surface collides with external rigid bodies and exerts equal-and-opposite reaction impulses/torques
 *   2. Bidirectional Rigid/Articulated <-> Structural Vibration Compliance:
 *      - Forward: real Rapier contact impulses + joint torques/harmonics excite modal/FEM structures
 *      - Feedback: passive mechanical impedance reaction impulse applied directly onto contacting
 *        Rapier rigid bodies + base reaction wrench on dynamic host mounts
 *      - Strict discrete passivity verified every coupled substep: E(k+1) - E(k) <= W_ext(k) + eps
 *   3. Bidirectional Contact Friction <-> Thermal <-> Viscosity / Elastomer Grip / Archard Wear:
 *      - Forward: real Rapier frictional slip power P_fric = F_t * |v_slip| + actuator Joule I^2 R
 *        + soft-tissue viscoelastic hysteresis power feed implicit `ThermalNodeModel`
 *      - Feedback: live temperature T updates Rapier collider friction mu(T), Andrade fluid
 *        viscosity eta(T), and copper winding resistance R(T) = R_0 * (1 + alpha_Cu * (T - T_0))
 *   4. Bidirectional Electromechanical Back-EMF & Bus Voltage Sag (`computeElectromechanicalTorque`):
 *      - I = clamp((V_app - k_e * omega_m) / R(T), -I_max, I_max), tau = N * k_t * I
 *      - Exact power conservation P_elec = P_mech + P_Joule (to machine precision when k_t = k_e)
 *   5. Iterative Gauss-Seidel Co-Simulation Orchestrator (`MultiphysicsCoupler`):
 *      - Relaxes stiff coupled interfaces from beginning-of-step state over `maxIterations` until
 *        interface residual < tolerance; tracks full energy/momentum/passivity audit
 *      - Complete deterministic `.save()` / `.load()` serialization for bit-exact `sim-snapshot.js`
 */

import { ThermalNodeModel } from './physical-mechanics.js';
import { StructuralVibrationEngine } from './structural-vibration.js';

const KELVIN_OFFSET = 273.15;
const GAS_CONSTANT_R = 8.314462618; // J/(mol*K)
const COPPER_ALPHA_PER_K = 0.00393; // 1/K temperature coefficient of copper resistivity at 20 C
const DEFAULT_REF_TEMP_K = 293.15; // 20 C

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function rotateByQuat(q, v, out) {
    const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    const vx = v[0], vy = v[1], vz = v[2];
    const tx = 2.0 * (qy * vz - qz * vy);
    const ty = 2.0 * (qz * vx - qx * vz);
    const tz = 2.0 * (qx * vy - qy * vx);
    out[0] = vx + qw * tx + qy * tz - qz * ty;
    out[1] = vy + qw * ty + qz * tx - qx * tz;
    out[2] = vz + qw * tz + qx * ty - qy * tx;
    return out;
}

function rotateByInvQuat(q, v, out) {
    const qx = -q.x, qy = -q.y, qz = -q.z, qw = q.w;
    const vx = v[0], vy = v[1], vz = v[2];
    const tx = 2.0 * (qy * vz - qz * vy);
    const ty = 2.0 * (qz * vx - qx * vz);
    const tz = 2.0 * (qx * vy - qy * vx);
    out[0] = vx + qw * tx + qy * tz - qz * ty;
    out[1] = vy + qw * ty + qz * tx - qx * tz;
    out[2] = vz + qw * tz + qx * ty - qy * tx;
    return out;
}

function invert3x3(m00, m01, m02, m10, m11, m12, m20, m21, m22, out, offset) {
    const c00 = m11 * m22 - m12 * m21;
    const c01 = -(m10 * m22 - m12 * m20);
    const c02 = m10 * m21 - m11 * m20;
    const det = m00 * c00 + m01 * c01 + m02 * c02;
    if (Math.abs(det) < 1e-18) return 0;
    const invDet = 1.0 / det;
    out[offset]     = c00 * invDet;
    out[offset + 1] = -(m01 * m22 - m02 * m21) * invDet;
    out[offset + 2] = (m01 * m12 - m02 * m11) * invDet;
    out[offset + 3] = c01 * invDet;
    out[offset + 4] = (m00 * m22 - m02 * m20) * invDet;
    out[offset + 5] = -(m00 * m12 - m02 * m10) * invDet;
    out[offset + 6] = c02 * invDet;
    out[offset + 7] = -(m00 * m21 - m01 * m20) * invDet;
    out[offset + 8] = (m00 * m11 - m01 * m10) * invDet;
    return det;
}

// ============================================================================
// 1. Soft-Tissue / Elastomer Constitutive Materials Table (Strict SI)
// ============================================================================

export const SOFT_TISSUE_MATERIALS = Object.freeze({
    muscle: Object.freeze({
        density: 1060.0,            // kg/m^3 skeletal muscle
        youngsModulus: 45.0e3,      // 45 kPa passive relaxed baseline
        poissonRatio: 0.43,         // near-incompressible without CST tet locking
        activeStiffeningBeta: 6.0,  // E_eff = E_0 * (1 + beta * a) -> ~315 kPa at full contraction
        dampingBeta: 0.008,         // Kelvin-Voigt viscoelastic relaxation time (s)
        dampingAlpha: 2.0,          // Rayleigh mass-proportional damping (1/s)
        friction: 0.55,
    }),
    adipose: Object.freeze({
        density: 920.0,             // kg/m^3 subcutaneous fat
        youngsModulus: 12.0e3,      // 12 kPa soft viscoelastic adipose
        poissonRatio: 0.44,
        activeStiffeningBeta: 0.0,
        dampingBeta: 0.016,         // high viscoelastic damping
        dampingAlpha: 3.5,
        friction: 0.50,
    }),
    skin: Object.freeze({
        density: 1100.0,            // kg/m^3 dermis/epidermis
        youngsModulus: 180.0e3,     // 180 kPa taut dermis
        poissonRatio: 0.42,
        activeStiffeningBeta: 0.0,
        dampingBeta: 0.006,
        dampingAlpha: 1.5,
        friction: 0.68,
    }),
    silicone_elastomer: Object.freeze({
        density: 1120.0,            // kg/m^3 soft robot fingertip / compliant gripper pad
        youngsModulus: 250.0e3,     // 250 kPa Shore 00-50 / A-10 silicone
        poissonRatio: 0.43,
        activeStiffeningBeta: 0.0,
        dampingBeta: 0.005,
        dampingAlpha: 1.2,
        friction: 0.95,
    }),
    foam_cushion: Object.freeze({
        density: 55.0,              // kg/m^3 polyurethane seat/mattress foam
        youngsModulus: 35.0e3,      // 35 kPa compliant seat foam
        poissonRatio: 0.28,
        activeStiffeningBeta: 0.0,
        dampingBeta: 0.012,
        dampingAlpha: 3.0,
        friction: 0.62,
    }),
});

function resolveSoftTissueMaterial(spec) {
    if (typeof spec === 'string') {
        const found = SOFT_TISSUE_MATERIALS[spec];
        if (!found) {
            throw new Error(`Unknown soft tissue material "${spec}". Available: ${Object.keys(SOFT_TISSUE_MATERIALS).join(', ')}`);
        }
        return { name: spec, ...found };
    }
    if (spec && typeof spec === 'object') {
        const base = typeof spec.material === 'string' && SOFT_TISSUE_MATERIALS[spec.material]
            ? SOFT_TISSUE_MATERIALS[spec.material]
            : SOFT_TISSUE_MATERIALS.silicone_elastomer;
        return {
            name: spec.name ?? spec.material ?? 'custom',
            density: Number(spec.density ?? base.density),
            youngsModulus: Number(spec.youngsModulus ?? base.youngsModulus),
            poissonRatio: clamp(Number(spec.poissonRatio ?? base.poissonRatio), 0.05, 0.47),
            activeStiffeningBeta: Math.max(0, Number(spec.activeStiffeningBeta ?? base.activeStiffeningBeta)),
            dampingBeta: Math.max(0, Number(spec.dampingBeta ?? base.dampingBeta)),
            dampingAlpha: Math.max(0, Number(spec.dampingAlpha ?? base.dampingAlpha)),
            friction: Math.max(0, Number(spec.friction ?? base.friction)),
        };
    }
    return { name: 'silicone_elastomer', ...SOFT_TISSUE_MATERIALS.silicone_elastomer };
}

// ============================================================================
// 2. Exact Rigid-Body Shape SDF Query (for Soft-Tissue <-> Rapier Contact)
// ============================================================================

const _sdfLocal = new Float64Array(3);
const _sdfNormLocal = new Float64Array(3);
const _sdfNormWorld = new Float64Array(3);

/**
 * Signed distance and outward unit normal (world frame) from point (px, py, pz) to a
 * SimEngine rigid body's shape at pose (bx, by, bz, q).
 * Returns `{ dist, nx, ny, nz }` (dist < 0 inside shape, dist > 0 outside).
 */
function queryBodyShapeSdf(px, py, pz, bx, by, bz, q, shape, out) {
    _sdfLocal[0] = px - bx;
    _sdfLocal[1] = py - by;
    _sdfLocal[2] = pz - bz;
    rotateByInvQuat(q, _sdfLocal, _sdfLocal);
    const lx = _sdfLocal[0], ly = _sdfLocal[1], lz = _sdfLocal[2];

    let dist = Infinity;
    let nlx = 0, nly = 0, nlz = 1;

    if (shape.type === 'box') {
        const hx = shape.hx, hy = shape.hy, hz = shape.hz;
        const dx = Math.abs(lx) - hx;
        const dy = Math.abs(ly) - hy;
        const dz = Math.abs(lz) - hz;
        if (dx > 0 || dy > 0 || dz > 0) {
            const ox = dx > 0 ? dx : 0;
            const oy = dy > 0 ? dy : 0;
            const oz = dz > 0 ? dz : 0;
            dist = Math.hypot(ox, oy, oz);
            if (dist > 1e-12) {
                nlx = (lx >= 0 ? ox : -ox) / dist;
                nly = (ly >= 0 ? oy : -oy) / dist;
                nlz = (lz >= 0 ? oz : -oz) / dist;
            }
        } else {
            // Inside box: push out through the closest face
            if (dx >= dy && dx >= dz) {
                dist = dx;
                nlx = lx >= 0 ? 1 : -1; nly = 0; nlz = 0;
            } else if (dy >= dx && dy >= dz) {
                dist = dy;
                nlx = 0; nly = ly >= 0 ? 1 : -1; nlz = 0;
            } else {
                dist = dz;
                nlx = 0; nly = 0; nlz = lz >= 0 ? 1 : -1;
            }
        }
    } else if (shape.type === 'sphere') {
        const r = shape.r;
        const len = Math.hypot(lx, ly, lz);
        dist = len - r;
        if (len > 1e-12) {
            nlx = lx / len; nly = ly / len; nlz = lz / len;
        }
    } else if (shape.type === 'capsule') {
        // Capsules run along body local Z in SimEngine
        const r = shape.r, half = shape.half;
        const cz = clamp(lz, -half, half);
        const rx = lx, ry = ly, rz = lz - cz;
        const len = Math.hypot(rx, ry, rz);
        dist = len - r;
        if (len > 1e-12) {
            nlx = rx / len; nly = ry / len; nlz = rz / len;
        }
    } else if (shape.type === 'cylinder') {
        // Cylinders run along body local Z in SimEngine
        const r = shape.r, half = shape.half;
        const radial = Math.hypot(lx, ly);
        const dr = radial - r;
        const dz = Math.abs(lz) - half;
        if (dr > 0 || dz > 0) {
            const or = dr > 0 ? dr : 0;
            const oz = dz > 0 ? dz : 0;
            dist = Math.hypot(or, oz);
            if (dist > 1e-12) {
                const invR = radial > 1e-12 ? or / (radial * dist) : 0;
                nlx = lx * invR;
                nly = ly * invR;
                nlz = (lz >= 0 ? oz : -oz) / dist;
            }
        } else if (dr >= dz) {
            dist = dr;
            if (radial > 1e-12) { nlx = lx / radial; nly = ly / radial; nlz = 0; }
        } else {
            dist = dz;
            nlx = 0; nly = 0; nlz = lz >= 0 ? 1 : -1;
        }
    } else if (shape.type === 'plane') {
        const nx = shape.normal ? shape.normal[0] : 0;
        const ny = shape.normal ? shape.normal[1] : 0;
        const nz = shape.normal ? shape.normal[2] : 1;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nlx = nx / nLen; nly = ny / nLen; nlz = nz / nLen;
        dist = lx * nlx + ly * nly + lz * nlz;
    } else {
        // Fallback bounding-box SDF for convex hulls / meshes
        const b = shape._cachedHalf;
        if (b) {
            const dx = Math.abs(lx - b.cx) - b.hx;
            const dy = Math.abs(ly - b.cy) - b.hy;
            const dz = Math.abs(lz - b.cz) - b.hz;
            if (dx > 0 || dy > 0 || dz > 0) {
                const ox = dx > 0 ? dx : 0, oy = dy > 0 ? dy : 0, oz = dz > 0 ? dz : 0;
                dist = Math.hypot(ox, oy, oz);
                if (dist > 1e-12) {
                    nlx = (lx - b.cx >= 0 ? ox : -ox) / dist;
                    nly = (ly - b.cy >= 0 ? oy : -oy) / dist;
                    nlz = (lz - b.cz >= 0 ? oz : -oz) / dist;
                }
            } else if (dx >= dy && dx >= dz) {
                dist = dx; nlx = lx - b.cx >= 0 ? 1 : -1; nly = 0; nlz = 0;
            } else if (dy >= dx && dy >= dz) {
                dist = dy; nlx = 0; nly = ly - b.cy >= 0 ? 1 : -1; nlz = 0;
            } else {
                dist = dz; nlx = 0; nly = 0; nlz = lz - b.cz >= 0 ? 1 : -1;
            }
        }
    }

    _sdfNormLocal[0] = nlx;
    _sdfNormLocal[1] = nly;
    _sdfNormLocal[2] = nlz;
    rotateByQuat(q, _sdfNormLocal, _sdfNormWorld);
    out[0] = dist;
    out[1] = _sdfNormWorld[0];
    out[2] = _sdfNormWorld[1];
    out[3] = _sdfNormWorld[2];
    return out;
}

function ensureShapeCache(shape) {
    if (!shape || shape.type === 'box' || shape.type === 'sphere' || shape.type === 'capsule' || shape.type === 'cylinder' || shape.type === 'plane' || shape._cachedHalf) {
        return;
    }
    const pts = shape.type === 'hull' ? shape.points
        : shape.type === 'hulls' ? shape.pieces.flat()
            : shape.vertices ? Array.from({ length: shape.vertices.length / 3 }, (_, i) => [shape.vertices[3 * i], shape.vertices[3 * i + 1], shape.vertices[3 * i + 2]])
                : null;
    if (!pts || !pts.length) return;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const p of pts) {
        if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
        if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
    shape._cachedHalf = {
        cx: 0.5 * (minX + maxX), cy: 0.5 * (minY + maxY), cz: 0.5 * (minZ + maxZ),
        hx: Math.max(1e-4, 0.5 * (maxX - minX)),
        hy: Math.max(1e-4, 0.5 * (maxY - minY)),
        hz: Math.max(1e-4, 0.5 * (maxZ - minZ)),
    };
}

// ============================================================================
// 3. VolumetricSoftTissueBody (Stable Neo-Hookean + Viscoelastic Soft Tissue)
// ============================================================================

/**
 * Declarative builder for a conforming 3D tetrahedral soft-tissue or elastomer pad
 * (human gluteal/thigh/forearm/palm/abdomen tissue, silicone robot fingertip, compliant seat).
 */
export function buildSoftTissuePad({
    id,
    parentBodyId = null,
    dimensions = [0.16, 0.16, 0.04],
    grid = [2, 2, 2],
    layers = null,
    material = 'silicone_elastomer',
    offsetLocal = [0, 0, 0],
    anchorFace = 'bottom',
    muscleActivation = 0.0,
    contactRadius = 0.001,
    contactStiffness = 2.5e4,
    contactDamping = 120.0,
    friction = null,
    substeps = 20,
    thermalNodeId = null,
    collideWith = null,
    gravity = [0, 0, -9.81],
} = {}) {
    if (!id || typeof id !== 'string') {
        throw new Error('buildSoftTissuePad requires a non-empty string id');
    }
    const sx = Array.isArray(dimensions) ? Number(dimensions[0]) : Number(dimensions.x ?? dimensions.length ?? 0.16);
    const sy = Array.isArray(dimensions) ? Number(dimensions[1]) : Number(dimensions.y ?? dimensions.width ?? 0.16);
    const sz = Array.isArray(dimensions) ? Number(dimensions[2]) : Number(dimensions.z ?? dimensions.height ?? 0.04);
    if (!(sx > 0 && sy > 0 && sz > 0)) {
        throw new Error(`SoftTissuePad "${id}" requires positive dimensions`);
    }

    const nx = Math.max(1, Math.floor(Array.isArray(grid) ? grid[0] : (grid.x ?? grid.nx ?? 2)));
    const ny = Math.max(1, Math.floor(Array.isArray(grid) ? grid[1] : (grid.y ?? grid.ny ?? 2)));
    const nz = Math.max(1, Math.floor(Array.isArray(grid) ? grid[2] : (grid.z ?? grid.nz ?? 2)));

    const ox = Number(offsetLocal[0]) || 0;
    const oy = Number(offsetLocal[1]) || 0;
    const oz = Number(offsetLocal[2]) || 0;

    const vx = nx + 1, vy = ny + 1, vz = nz + 1;
    const vid = (ix, iy, iz) => (ix * vy + iy) * vz + iz;

    const restLocal = [];
    const anchorIndices = [];
    const outerSurfaceIndices = [];
    const freeSurfaceIndices = [];

    for (let ix = 0; ix < vx; ix++) {
        const x = ox - 0.5 * sx + (ix / nx) * sx;
        for (let iy = 0; iy < vy; iy++) {
            const y = oy - 0.5 * sy + (iy / ny) * sy;
            for (let iz = 0; iz < vz; iz++) {
                const z = oz - 0.5 * sz + (iz / nz) * sz;
                const idx = restLocal.length;
                restLocal.push([x, y, z]);

                const isAnchor =
                    (anchorFace === 'bottom' && iz === 0) ||
                    (anchorFace === 'top' && iz === nz) ||
                    (anchorFace === 'left' && ix === 0) ||
                    (anchorFace === 'right' && ix === nx) ||
                    (anchorFace === 'back' && iy === 0) ||
                    (anchorFace === 'front' && iy === ny);

                const isOuter =
                    (anchorFace === 'bottom' && iz === nz) ||
                    (anchorFace === 'top' && iz === 0) ||
                    (anchorFace === 'left' && ix === nx) ||
                    (anchorFace === 'right' && ix === 0) ||
                    (anchorFace === 'back' && iy === ny) ||
                    (anchorFace === 'front' && iy === 0);

                const isBoundary = ix === 0 || ix === nx || iy === 0 || iy === ny || iz === 0 || iz === nz;

                if (isAnchor) {
                    anchorIndices.push(idx);
                } else {
                    if (isOuter) outerSurfaceIndices.push(idx);
                    if (isBoundary) freeSurfaceIndices.push(idx);
                }
            }
        }
    }

    // Build normalized layer bands along thickness coordinate u in [0, 1] (0 = anchored inner face, 1 = outer surface)
    let layerBands = null;
    if (Array.isArray(layers) && layers.length > 0) {
        const totalFrac = layers.reduce((acc, l) => acc + Math.max(1e-6, Number(l.fraction ?? 1 / layers.length)), 0);
        let cursor = 0;
        layerBands = layers.map(l => {
            const frac = Math.max(1e-6, Number(l.fraction ?? 1 / layers.length)) / totalFrac;
            const u0 = cursor;
            cursor += frac;
            return { u0, u1: cursor, mat: resolveSoftTissueMaterial(l.material ?? l) };
        });
        layerBands[layerBands.length - 1].u1 = 1.000001;
    }

    const thicknessCoord = (ix, iy, iz) => {
        if (anchorFace === 'bottom') return (iz + 0.5) / nz;
        if (anchorFace === 'top') return 1.0 - (iz + 0.5) / nz;
        if (anchorFace === 'left') return (ix + 0.5) / nx;
        if (anchorFace === 'right') return 1.0 - (ix + 0.5) / nx;
        if (anchorFace === 'back') return (iy + 0.5) / ny;
        if (anchorFace === 'front') return 1.0 - (iy + 0.5) / ny;
        return (iz + 0.5) / nz;
    };

    const defaultMat = resolveSoftTissueMaterial(material);
    const tets = [];
    const tetMaterials = [];

    for (let ix = 0; ix < nx; ix++) {
        for (let iy = 0; iy < ny; iy++) {
            for (let iz = 0; iz < nz; iz++) {
                const c000 = vid(ix, iy, iz);
                const c100 = vid(ix + 1, iy, iz);
                const c010 = vid(ix, iy + 1, iz);
                const c110 = vid(ix + 1, iy + 1, iz);
                const c001 = vid(ix, iy, iz + 1);
                const c101 = vid(ix + 1, iy, iz + 1);
                const c011 = vid(ix, iy + 1, iz + 1);
                const c111 = vid(ix + 1, iy + 1, iz + 1);

                let cellMat = defaultMat;
                if (layerBands) {
                    const u = thicknessCoord(ix, iy, iz);
                    cellMat = layerBands.find(b => u >= b.u0 && u <= b.u1)?.mat ?? layerBands[layerBands.length - 1].mat;
                }

                // Conforming 6-tet Kuhn decomposition (all positively oriented)
                const cellTets = [
                    [c000, c100, c110, c111],
                    [c000, c100, c111, c101],
                    [c000, c101, c111, c001],
                    [c000, c001, c111, c011],
                    [c000, c011, c111, c010],
                    [c000, c010, c111, c110],
                ];
                for (let t = 0; t < 6; t++) {
                    tets.push(cellTets[t]);
                    tetMaterials.push(cellMat);
                }
            }
        }
    }

    const outerNormalLocal =
        anchorFace === 'bottom' ? [0, 0, 1]
            : anchorFace === 'top' ? [0, 0, -1]
                : anchorFace === 'left' ? [1, 0, 0]
                    : anchorFace === 'right' ? [-1, 0, 0]
                        : anchorFace === 'back' ? [0, 1, 0]
                            : [0, -1, 0];

    return new VolumetricSoftTissueBody({
        id,
        parentBodyId,
        restLocal,
        tets,
        tetMaterials,
        anchorIndices,
        surfaceIndices: freeSurfaceIndices,
        outerSurfaceIndices,
        outerNormalLocal,
        thicknessM: anchorFace === 'bottom' || anchorFace === 'top' ? sz : (anchorFace === 'left' || anchorFace === 'right' ? sx : sy),
        muscleActivation,
        contactRadius,
        contactStiffness,
        contactDamping,
        friction: friction !== null && friction !== undefined ? Number(friction) : defaultMat.friction,
        substeps,
        thermalNodeId,
        collideWith,
        gravity,
    });
}

/**
 * 3D Volumetric Stable Neo-Hookean + Kelvin-Voigt Viscoelastic Soft Tissue / Elastomer Body.
 *
 * Uses exact Smith et al. (2018) Stable Neo-Hookean strain energy density:
 *   Psi(F) = (mu/2) (I_C - 3) - mu (J - 1) + (lambda/2) (J - 1)^2
 * with first Piola-Kirchhoff stress:
 *   P_el(F) = mu F + (lambda (J - 1) - mu) cof(F)
 * and passive Kelvin-Voigt viscoelastic rate stress:
 *   P_visc(F, F_dot) = beta_d * (mu F_dot + lambda (cof(F) : F_dot) cof(F))
 * guaranteeing P_visc : F_dot >= 0 everywhere.
 */
export class VolumetricSoftTissueBody {
    constructor({
        id,
        parentBodyId = null,
        restLocal,
        tets,
        tetMaterials = null,
        material = 'silicone_elastomer',
        anchorIndices = [],
        surfaceIndices = null,
        outerSurfaceIndices = null,
        outerNormalLocal = [0, 0, 1],
        thicknessM = 0.04,
        muscleActivation = 0.0,
        contactRadius = 0.001,
        contactStiffness = 2.5e4,
        contactDamping = 120.0,
        friction = 0.6,
        substeps = 20,
        thermalNodeId = null,
        collideWith = null,
        gravity = [0, 0, -9.81],
    } = {}) {
        if (!id || typeof id !== 'string') {
            throw new Error('VolumetricSoftTissueBody requires a non-empty string id');
        }
        if (!Array.isArray(restLocal) || restLocal.length < 4) {
            throw new Error(`VolumetricSoftTissueBody "${id}" requires at least 4 vertices`);
        }
        if (!Array.isArray(tets) || tets.length < 1) {
            throw new Error(`VolumetricSoftTissueBody "${id}" requires at least 1 tetrahedron`);
        }

        this.id = id;
        this.parentBodyId = parentBodyId ?? null;
        this.nVerts = restLocal.length;
        this.nTets = tets.length;
        this.thicknessM = Math.max(1e-4, Number(thicknessM) || 0.04);
        this.outerNormalLocal = [Number(outerNormalLocal[0]) || 0, Number(outerNormalLocal[1]) || 0, Number(outerNormalLocal[2]) || 1];
        this.contactRadius = Math.max(0, Number(contactRadius) || 0.001);
        this.contactStiffness = Math.max(10.0, Number(contactStiffness) || 2.5e4);
        this.contactDamping = Math.max(0, Number(contactDamping) || 120.0);
        this.friction = Math.max(0, Number(friction) || 0.6);
        this.substeps = clamp(Math.floor(Number(substeps) || 20), 4, 64);
        this.thermalNodeId = thermalNodeId ?? null;
        this.collideWith = Array.isArray(collideWith) ? [...collideWith] : null;
        this.gravity = [Number(gravity[0]) || 0, Number(gravity[1]) || 0, Number(gravity[2]) || -9.81];

        this.restLocal = new Float64Array(this.nVerts * 3);
        for (let i = 0; i < this.nVerts; i++) {
            this.restLocal[3 * i] = Number(restLocal[i][0]) || 0;
            this.restLocal[3 * i + 1] = Number(restLocal[i][1]) || 0;
            this.restLocal[3 * i + 2] = Number(restLocal[i][2]) || 0;
        }

        this.pos = Float64Array.from(this.restLocal);
        this.vel = new Float64Array(this.nVerts * 3);
        this.anchored = new Uint8Array(this.nVerts);
        for (const idx of anchorIndices) {
            if (idx >= 0 && idx < this.nVerts) this.anchored[idx] = 1;
        }
        this.anchorIndices = Int32Array.from(anchorIndices.filter(i => i >= 0 && i < this.nVerts));

        const defaultSurf = [];
        for (let i = 0; i < this.nVerts; i++) {
            if (!this.anchored[i]) defaultSurf.push(i);
        }
        this.surfaceIndices = Int32Array.from(surfaceIndices && surfaceIndices.length ? surfaceIndices : defaultSurf);
        this.outerSurfaceIndices = Int32Array.from(outerSurfaceIndices && outerSurfaceIndices.length ? outerSurfaceIndices : this.surfaceIndices);

        // Tetrahedral topology & precomputed rest Dm^-1, volumes, materials, lumped masses
        this.tets = new Int32Array(this.nTets * 4);
        this.tetDmInv = new Float64Array(this.nTets * 9);
        this.tetVol = new Float64Array(this.nTets);
        this.tetBaseE = new Float64Array(this.nTets);
        this.tetNu = new Float64Array(this.nTets);
        this.tetActiveBeta = new Float64Array(this.nTets);
        this.tetDampBeta = new Float64Array(this.nTets);
        this.tetDampAlpha = new Float64Array(this.nTets);
        this.tetMu = new Float64Array(this.nTets);
        this.tetLam = new Float64Array(this.nTets);
        this.tetMaterialNames = new Array(this.nTets);

        this.mass = new Float64Array(this.nVerts);
        this.totalVolume = 0;
        this.totalMass = 0;

        const defaultMat = resolveSoftTissueMaterial(material);
        const X = this.restLocal;

        for (let e = 0; e < this.nTets; e++) {
            let i0 = tets[e][0] | 0;
            let i1 = tets[e][1] | 0;
            let i2 = tets[e][2] | 0;
            let i3 = tets[e][3] | 0;

            let d00 = X[3 * i1] - X[3 * i0], d10 = X[3 * i1 + 1] - X[3 * i0 + 1], d20 = X[3 * i1 + 2] - X[3 * i0 + 2];
            let d01 = X[3 * i2] - X[3 * i0], d11 = X[3 * i2 + 1] - X[3 * i0 + 1], d21 = X[3 * i2 + 2] - X[3 * i0 + 2];
            let d02 = X[3 * i3] - X[3 * i0], d12 = X[3 * i3 + 1] - X[3 * i0 + 1], d22 = X[3 * i3 + 2] - X[3 * i0 + 2];

            let det = invert3x3(d00, d01, d02, d10, d11, d12, d20, d21, d22, this.tetDmInv, 9 * e);
            if (det < 0) {
                // Ensure positive orientation so J = det(F) = +1 at rest
                const tmp = i2; i2 = i3; i3 = tmp;
                d01 = X[3 * i2] - X[3 * i0]; d11 = X[3 * i2 + 1] - X[3 * i0 + 1]; d21 = X[3 * i2 + 2] - X[3 * i0 + 2];
                d02 = X[3 * i3] - X[3 * i0]; d12 = X[3 * i3 + 1] - X[3 * i0 + 1]; d22 = X[3 * i3 + 2] - X[3 * i0 + 2];
                det = invert3x3(d00, d01, d02, d10, d11, d12, d20, d21, d22, this.tetDmInv, 9 * e);
            }
            const vol = Math.max(1e-12, det / 6.0);
            this.tets[4 * e] = i0;
            this.tets[4 * e + 1] = i1;
            this.tets[4 * e + 2] = i2;
            this.tets[4 * e + 3] = i3;
            this.tetVol[e] = vol;
            this.totalVolume += vol;

            const mat = tetMaterials && tetMaterials[e] ? resolveSoftTissueMaterial(tetMaterials[e]) : defaultMat;
            this.tetBaseE[e] = mat.youngsModulus;
            this.tetNu[e] = mat.poissonRatio;
            this.tetActiveBeta[e] = mat.activeStiffeningBeta;
            this.tetDampBeta[e] = mat.dampingBeta;
            this.tetDampAlpha[e] = mat.dampingAlpha;
            this.tetMaterialNames[e] = mat.name;

            const mTet = mat.density * vol;
            this.totalMass += mTet;
            const quarter = 0.25 * mTet;
            this.mass[i0] += quarter;
            this.mass[i1] += quarter;
            this.mass[i2] += quarter;
            this.mass[i3] += quarter;
        }
        for (let i = 0; i < this.nVerts; i++) {
            if (this.mass[i] < 1e-7) this.mass[i] = 1e-7;
        }

        // Scratch arrays (zero per-step allocation)
        this._force = new Float64Array(this.nVerts * 3);
        this._kDiag = new Float64Array(this.nVerts);
        this._cDiag = new Float64Array(this.nVerts);
        this._tmpV = new Float64Array(3);
        this._sdfOut = new Float64Array(4);

        // Live telemetry & coupling state
        this.initializedToParent = false;
        this.muscleActivation = 0.0;
        this.setMuscleActivation(muscleActivation);
        this.elasticEnergyJ = 0.0;
        this.kineticEnergyJ = 0.0;
        this.hysteresisPowerW = 0.0;
        this.maxIndentationM = 0.0;
        this.meanIndentationM = 0.0;
        this.contactNodeCount = 0;
        this.lastReactionOnParent = [0, 0, 0, 0, 0, 0]; // [Fx, Fy, Fz, Tx, Ty, Tz]
        this.lastReactionsOnBodies = {}; // bodyId -> [Fx, Fy, Fz, Tx, Ty, Tz]
        this.netMomentumError = 0.0;
    }

    /**
     * Update live skeletal muscle activation a in [0, 1], immediately stiffening
     * muscle-layer tetrahedra via E_eff = E_0 * (1 + beta_act * a).
     */
    setMuscleActivation(activation) {
        const a = clamp(Number(activation) || 0, 0, 1);
        this.muscleActivation = a;
        for (let e = 0; e < this.nTets; e++) {
            const E = this.tetBaseE[e] * (1.0 + this.tetActiveBeta[e] * a);
            const nu = this.tetNu[e];
            this.tetMu[e] = E / (2.0 * (1.0 + nu));
            this.tetLam[e] = (E * nu) / ((1.0 + nu) * (1.0 - 2.0 * nu));
        }
    }

    /** Snap all mesh vertices rigidly to parent pose `(p, q)` (called once on first bind). */
    syncToParentPose(parentPose) {
        const p = parentPose.p;
        const q = parentPose.q;
        const v = parentPose.v ?? { x: 0, y: 0, z: 0 };
        const w = parentPose.w ?? { x: 0, y: 0, z: 0 };
        const tmp = this._tmpV;
        for (let i = 0; i < this.nVerts; i++) {
            const o = 3 * i;
            tmp[0] = this.restLocal[o];
            tmp[1] = this.restLocal[o + 1];
            tmp[2] = this.restLocal[o + 2];
            rotateByQuat(q, tmp, tmp);
            this.pos[o] = p.x + tmp[0];
            this.pos[o + 1] = p.y + tmp[1];
            this.pos[o + 2] = p.z + tmp[2];
            this.vel[o] = v.x + (w.y * tmp[2] - w.z * tmp[1]);
            this.vel[o + 1] = v.y + (w.z * tmp[0] - w.x * tmp[2]);
            this.vel[o + 2] = v.z + (w.x * tmp[1] - w.y * tmp[0]);
        }
        this.initializedToParent = true;
    }

    /**
     * Advance the volumetric soft-tissue mesh by `dt` seconds against a live parent rigid body
     * and external rigid bodies, computing exact Stable Neo-Hookean + Kelvin-Voigt internal forces,
     * contact impulses/torques on external bodies, and equal-and-opposite anchor reactions on parent.
     *
     * Uses substepped dynamic proxy evolution for contacting bodies so heavy/light rigid indenters
     * achieve smooth, jitter-free equilibrium with zero penetration blowup and verified Newton's 3rd law.
     */
    step(dt, { parentPose = null, externalBodies = [], gravity = null } = {}) {
        if (!(dt > 0)) return { reactionsOnBodies: {}, reactionOnParent: [0, 0, 0, 0, 0, 0], hysteresisPowerW: 0 };

        const g = gravity ?? this.gravity;
        const pPose = parentPose ?? {
            p: { x: 0, y: 0, z: 0 },
            q: { x: 0, y: 0, z: 0, w: 1 },
            v: { x: 0, y: 0, z: 0 },
            w: { x: 0, y: 0, z: 0 },
            com: { x: 0, y: 0, z: 0 },
            isDynamic: false,
            mass: Infinity,
        };

        if (!this.initializedToParent) {
            this.syncToParentPose(pPose);
        }

        // Build per-step dynamic proxy states for contacting external bodies so substeps remain unconditionally stable
        const proxies = externalBodies.map(b => {
            ensureShapeCache(b.shape);
            return {
                id: b.id,
                shape: b.shape,
                isDynamic: !!b.isDynamic,
                mass: b.isDynamic ? Math.max(1e-6, b.mass) : Infinity,
                px: b.p.x, py: b.p.y, pz: b.p.z,
                comX: b.com.x, comY: b.com.y, comZ: b.com.z,
                q: b.q,
                vx: b.v.x, vy: b.v.y, vz: b.v.z,
                wx: b.w.x, wy: b.w.y, wz: b.w.z,
                jx: 0, jy: 0, jz: 0,
                lx: 0, ly: 0, lz: 0,
                touched: false,
            };
        });

        const nSub = this.substeps;
        const h = dt / nSub;
        const pos = this.pos;
        const vel = this.vel;
        const force = this._force;
        const kDiag = this._kDiag;
        const cDiag = this._cDiag;
        const mass = this.mass;
        const anchored = this.anchored;
        const tets = this.tets;
        const dmInv = this.tetDmInv;
        const tetVol = this.tetVol;
        const tetMu = this.tetMu;
        const tetLam = this.tetLam;
        const tetDampBeta = this.tetDampBeta;
        const tetDampAlpha = this.tetDampAlpha;
        const surf = this.surfaceIndices;
        const tmp = this._tmpV;
        const sdfOut = this._sdfOut;

        const cRad = this.contactRadius;
        const kC = this.contactStiffness;
        const cC = this.contactDamping;
        const muC = this.friction;

        let parentJx = 0, parentJy = 0, parentJz = 0;
        let parentLx = 0, parentLy = 0, parentLz = 0;
        let totalHystEnergy = 0;
        let elasticE = 0;
        let contactCountLast = 0;
        let momentumErrSum = 0;

        // Parent kinematic position advances slightly with parent velocity across substeps
        const pBaseX = pPose.p.x, pBaseY = pPose.p.y, pBaseZ = pPose.p.z;
        const pVx = pPose.v.x, pVy = pPose.v.y, pVz = pPose.v.z;
        const pWx = pPose.w.x, pWy = pPose.w.y, pWz = pPose.w.z;
        const pQ = pPose.q;
        const pComX = pPose.com.x, pComY = pPose.com.y, pComZ = pPose.com.z;

        for (let sub = 0; sub < nSub; sub++) {
            const tSub = (sub + 1) * h;
            const curPx = pBaseX + pVx * tSub;
            const curPy = pBaseY + pVy * tSub;
            const curPz = pBaseZ + pVz * tSub;

            // 1. Anchor inner boundary vertices to live parent SE(3) pose
            for (let ai = 0; ai < this.anchorIndices.length; ai++) {
                const idx = this.anchorIndices[ai];
                const o = 3 * idx;
                tmp[0] = this.restLocal[o];
                tmp[1] = this.restLocal[o + 1];
                tmp[2] = this.restLocal[o + 2];
                rotateByQuat(pQ, tmp, tmp);
                pos[o] = curPx + tmp[0];
                pos[o + 1] = curPy + tmp[1];
                pos[o + 2] = curPz + tmp[2];
                vel[o] = pVx + (pWy * tmp[2] - pWz * tmp[1]);
                vel[o + 1] = pVy + (pWz * tmp[0] - pWx * tmp[2]);
                vel[o + 2] = pVz + (pWx * tmp[1] - pWy * tmp[0]);
            }

            // 2. Zero forces & implicit diagonals; add gravity + Rayleigh mass damping on free vertices
            force.fill(0);
            kDiag.fill(0);
            cDiag.fill(0);
            for (let i = 0; i < this.nVerts; i++) {
                if (anchored[i]) continue;
                const o = 3 * i;
                const m = mass[i];
                force[o] = m * g[0];
                force[o + 1] = m * g[1];
                force[o + 2] = m * g[2];
            }

            // 3. Exact Stable Neo-Hookean + Kelvin-Voigt viscoelastic tet assembly
            let stepElasticE = 0;
            let stepHystW = 0;
            let internalSumX = 0, internalSumY = 0, internalSumZ = 0;

            for (let e = 0; e < this.nTets; e++) {
                const vol = tetVol[e];
                const mu = tetMu[e];
                const lam = tetLam[e];
                const betaD = tetDampBeta[e];
                const alphaD = tetDampAlpha[e];

                const i0 = tets[4 * e], i1 = tets[4 * e + 1], i2 = tets[4 * e + 2], i3 = tets[4 * e + 3];
                const o0 = 3 * i0, o1 = 3 * i1, o2 = 3 * i2, o3 = 3 * i3;

                // Ds = [x1 - x0, x2 - x0, x3 - x0]
                const d00 = pos[o1] - pos[o0], d10 = pos[o1 + 1] - pos[o0 + 1], d20 = pos[o1 + 2] - pos[o0 + 2];
                const d01 = pos[o2] - pos[o0], d11 = pos[o2 + 1] - pos[o0 + 1], d21 = pos[o2 + 2] - pos[o0 + 2];
                const d02 = pos[o3] - pos[o0], d12 = pos[o3 + 1] - pos[o0 + 1], d22 = pos[o3 + 2] - pos[o0 + 2];

                // Ds_dot = [v1 - v0, v2 - v0, v3 - v0]
                const vd00 = vel[o1] - vel[o0], vd10 = vel[o1 + 1] - vel[o0 + 1], vd20 = vel[o1 + 2] - vel[o0 + 2];
                const vd01 = vel[o2] - vel[o0], vd11 = vel[o2 + 1] - vel[o0 + 1], vd21 = vel[o2 + 2] - vel[o0 + 2];
                const vd02 = vel[o3] - vel[o0], vd12 = vel[o3 + 1] - vel[o0 + 1], vd22 = vel[o3 + 2] - vel[o0 + 2];

                const mOff = 9 * e;
                const m00 = dmInv[mOff],     m01 = dmInv[mOff + 1], m02 = dmInv[mOff + 2];
                const m10 = dmInv[mOff + 3], m11 = dmInv[mOff + 4], m12 = dmInv[mOff + 5];
                const m20 = dmInv[mOff + 6], m21 = dmInv[mOff + 7], m22 = dmInv[mOff + 8];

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

                // F_dot = Ds_dot * DmInv
                const fd0x = vd00 * m00 + vd01 * m10 + vd02 * m20;
                const fd0y = vd10 * m00 + vd11 * m10 + vd12 * m20;
                const fd0z = vd20 * m00 + vd21 * m10 + vd22 * m20;
                const fd1x = vd00 * m01 + vd01 * m11 + vd02 * m21;
                const fd1y = vd10 * m01 + vd11 * m11 + vd12 * m21;
                const fd1z = vd20 * m01 + vd21 * m11 + vd22 * m21;
                const fd2x = vd00 * m02 + vd01 * m12 + vd02 * m22;
                const fd2y = vd10 * m02 + vd11 * m12 + vd12 * m22;
                const fd2z = vd20 * m02 + vd21 * m12 + vd22 * m22;

                // cof(F) columns c0, c1, c2
                const c0x = f1y * f2z - f1z * f2y, c0y = f1z * f2x - f1x * f2z, c0z = f1x * f2y - f1y * f2x;
                const c1x = f2y * f0z - f2z * f0y, c1y = f2z * f0x - f2x * f0z, c1z = f2x * f0y - f2y * f0x;
                const c2x = f0y * f1z - f0z * f1y, c2y = f0z * f1x - f0x * f1z, c2z = f0x * f1y - f0y * f1x;

                const J = f0x * c0x + f0y * c0y + f0z * c0z;
                const ic = f0x * f0x + f0y * f0y + f0z * f0z
                         + f1x * f1x + f1y * f1y + f1z * f1z
                         + f2x * f2x + f2y * f2y + f2z * f2z;

                // Smith et al. (2018) Stable Neo-Hookean strain energy:
                // Psi = (mu/2)(I_C - 3) - mu(J - 1) + (lambda/2)(J - 1)^2
                const jm1 = J - 1.0;
                stepElasticE += vol * (0.5 * mu * (ic - 3.0) - mu * jm1 + 0.5 * lam * jm1 * jm1);

                // Kelvin-Voigt viscoelastic dissipation rate (strictly >= 0)
                const jDot = c0x * fd0x + c0y * fd0y + c0z * fd0z
                           + c1x * fd1x + c1y * fd1y + c1z * fd1z
                           + c2x * fd2x + c2y * fd2y + c2z * fd2z;
                const fdNormSq = fd0x * fd0x + fd0y * fd0y + fd0z * fd0z
                               + fd1x * fd1x + fd1y * fd1y + fd1z * fd1z
                               + fd2x * fd2x + fd2y * fd2y + fd2z * fd2z;
                const etaS = betaD * mu;
                const etaV = betaD * lam;
                stepHystW += vol * (etaS * fdNormSq + etaV * jDot * jDot);

                // Total 1st Piola-Kirchhoff stress P = P_el + P_visc
                const coeffCof = (lam * jm1 - mu) + etaV * jDot;
                const p0x = mu * f0x + etaS * fd0x + coeffCof * c0x;
                const p0y = mu * f0y + etaS * fd0y + coeffCof * c0y;
                const p0z = mu * f0z + etaS * fd0z + coeffCof * c0z;
                const p1x = mu * f1x + etaS * fd1x + coeffCof * c1x;
                const p1y = mu * f1y + etaS * fd1y + coeffCof * c1y;
                const p1z = mu * f1z + etaS * fd1z + coeffCof * c1z;
                const p2x = mu * f2x + etaS * fd2x + coeffCof * c2x;
                const p2y = mu * f2y + etaS * fd2y + coeffCof * c2y;
                const p2z = mu * f2z + etaS * fd2z + coeffCof * c2z;

                // Nodal forces: H = -vol * P * DmInv^T
                const f1nx = -vol * (p0x * m00 + p1x * m01 + p2x * m02);
                const f1ny = -vol * (p0y * m00 + p1y * m01 + p2y * m02);
                const f1nz = -vol * (p0z * m00 + p1z * m01 + p2z * m02);

                const f2nx = -vol * (p0x * m10 + p1x * m11 + p2x * m12);
                const f2ny = -vol * (p0y * m10 + p1y * m11 + p2y * m12);
                const f2nz = -vol * (p0z * m10 + p1z * m11 + p2z * m12);

                const f3nx = -vol * (p0x * m20 + p1x * m21 + p2x * m22);
                const f3ny = -vol * (p0y * m20 + p1y * m21 + p2y * m22);
                const f3nz = -vol * (p0z * m20 + p1z * m21 + p2z * m22);

                const f0nx = -(f1nx + f2nx + f3nx);
                const f0ny = -(f1ny + f2ny + f3ny);
                const f0nz = -(f1nz + f2nz + f3nz);

                force[o0] += f0nx; force[o0 + 1] += f0ny; force[o0 + 2] += f0nz;
                force[o1] += f1nx; force[o1 + 1] += f1ny; force[o1 + 2] += f1nz;
                force[o2] += f2nx; force[o2 + 1] += f2ny; force[o2 + 2] += f2nz;
                force[o3] += f3nx; force[o3 + 1] += f3ny; force[o3 + 2] += f3nz;

                internalSumX += f0nx + f1nx + f2nx + f3nx;
                internalSumY += f0ny + f1ny + f2ny + f3ny;
                internalSumZ += f0nz + f1nz + f2nz + f3nz;

                // Diagonal stiffness & damping bounds for unconditionally stable implicit diagonal update
                const effMod = vol * (lam + 2.0 * mu);
                const g1Sq = m00 * m00 + m01 * m01 + m02 * m02;
                const g2Sq = m10 * m10 + m11 * m11 + m12 * m12;
                const g3Sq = m20 * m20 + m21 * m21 + m22 * m22;
                const g0x = -(m00 + m10 + m20), g0y = -(m01 + m11 + m21), g0z = -(m02 + m12 + m22);
                const g0Sq = g0x * g0x + g0y * g0y + g0z * g0z;

                const k0 = effMod * g0Sq, k1 = effMod * g1Sq, k2 = effMod * g2Sq, k3 = effMod * g3Sq;
                kDiag[i0] += k0; kDiag[i1] += k1; kDiag[i2] += k2; kDiag[i3] += k3;
                cDiag[i0] += betaD * k0 + alphaD * 0.25 * mass[i0];
                cDiag[i1] += betaD * k1 + alphaD * 0.25 * mass[i1];
                cDiag[i2] += betaD * k2 + alphaD * 0.25 * mass[i2];
                cDiag[i3] += betaD * k3 + alphaD * 0.25 * mass[i3];
            }

            momentumErrSum += Math.hypot(internalSumX, internalSumY, internalSumZ);

            // Accumulate Rayleigh mass-proportional damping force on free vertices
            for (let i = 0; i < this.nVerts; i++) {
                if (anchored[i]) continue;
                const o = 3 * i;
                const aDamp = 1.5 * mass[i];
                force[o] -= aDamp * vel[o];
                force[o + 1] -= aDamp * vel[o + 1];
                force[o + 2] -= aDamp * vel[o + 2];
                cDiag[i] += aDamp;
            }

            // 4. Outer surface contact against external rigid bodies (exact Newton's 3rd law!)
            let subContactNodes = 0;
            for (let bi = 0; bi < proxies.length; bi++) {
                const pb = proxies[bi];
                let fxOnB = 0, fyOnB = 0, fzOnB = 0;
                let txOnB = 0, tyOnB = 0, tzOnB = 0;

                for (let si = 0; si < surf.length; si++) {
                    const idx = surf[si];
                    const o = 3 * idx;
                    const vx = pos[o], vy = pos[o + 1], vz = pos[o + 2];
                    queryBodyShapeSdf(vx, vy, vz, pb.px, pb.py, pb.pz, pb.q, pb.shape, sdfOut);
                    const dist = sdfOut[0];
                    if (dist >= cRad) continue;

                    const pen = cRad - dist;
                    const nx = sdfOut[1], ny = sdfOut[2], nz = sdfOut[3];

                    // Velocity of external body at contact point
                    const rbx = vx - pb.comX, rby = vy - pb.comY, rbz = vz - pb.comZ;
                    const vbPtX = pb.vx + (pb.wy * rbz - pb.wz * rby);
                    const vbPtY = pb.vy + (pb.wz * rbx - pb.wx * rbz);
                    const vbPtZ = pb.vz + (pb.wx * rby - pb.wy * rbx);

                    const relVx = vel[o] - vbPtX;
                    const relVy = vel[o + 1] - vbPtY;
                    const relVz = vel[o + 2] - vbPtZ;
                    const vn = relVx * nx + relVy * ny + relVz * nz;

                    // Passive Hunt-Crossley / Kelvin-Voigt contact barrier (zero artificial glue: fn >= 0)
                    const dampGate = Math.min(1.0, pen / Math.max(1e-4, cRad) + 0.25);
                    const fn = Math.max(0.0, kC * pen - cC * dampGate * vn);
                    if (fn <= 0.0) continue;

                    // Tangential Coulomb friction opposing relative slip
                    const vtX = relVx - vn * nx;
                    const vtY = relVy - vn * ny;
                    const vtZ = relVz - vn * nz;
                    const vtMag = Math.hypot(vtX, vtY, vtZ);
                    let ftx = 0, fty = 0, ftz = 0;
                    if (vtMag > 1e-8 && muC > 0) {
                        const ftMax = muC * fn;
                        const ftVisc = cC * 0.5 * vtMag;
                        const ftMag = Math.min(ftMax, ftVisc);
                        const s = -ftMag / vtMag;
                        ftx = vtX * s;
                        fty = vtY * s;
                        ftz = vtZ * s;
                        // Frictional contact dissipation contributes to heat
                        stepHystW += ftMag * vtMag;
                    }

                    const fNodeX = fn * nx + ftx;
                    const fNodeY = fn * ny + fty;
                    const fNodeZ = fn * nz + ftz;

                    force[o] += fNodeX;
                    force[o + 1] += fNodeY;
                    force[o + 2] += fNodeZ;
                    kDiag[idx] += kC;
                    cDiag[idx] += cC * dampGate;

                    // Equal-and-opposite reaction onto external rigid body B
                    const rfx = -fNodeX, rfy = -fNodeY, rfz = -fNodeZ;
                    fxOnB += rfx; fyOnB += rfy; fzOnB += rfz;
                    txOnB += rby * rfz - rbz * rfy;
                    tyOnB += rbz * rfx - rbx * rfz;
                    tzOnB += rbx * rfy - rby * rfx;
                    pb.touched = true;
                    subContactNodes++;
                }

                if (fxOnB !== 0 || fyOnB !== 0 || fzOnB !== 0) {
                    pb.jx += fxOnB * h;
                    pb.jy += fyOnB * h;
                    pb.jz += fzOnB * h;
                    pb.lx += txOnB * h;
                    pb.ly += tyOnB * h;
                    pb.lz += tzOnB * h;
                }

                // Evolve dynamic proxy body smoothly inside substeps so contact force never overshoots m*v
                if (pb.isDynamic) {
                    const invM = 1.0 / pb.mass;
                    pb.vx += (fxOnB * invM + g[0]) * h;
                    pb.vy += (fyOnB * invM + g[1]) * h;
                    pb.vz += (fzOnB * invM + g[2]) * h;
                    pb.px += pb.vx * h;
                    pb.py += pb.vy * h;
                    pb.pz += pb.vz * h;
                    pb.comX += pb.vx * h;
                    pb.comY += pb.vy * h;
                    pb.comZ += pb.vz * h;
                }
            }

            // 5. Collect exact anchor reaction wrench onto parent bone / rigid body (Newton's 3rd law)
            // Internal tet forces on anchored vertex i are `force[i]`; soft tissue transmits `+force[i]` onto parent.
            for (let ai = 0; ai < this.anchorIndices.length; ai++) {
                const idx = this.anchorIndices[ai];
                const o = 3 * idx;
                const fx = force[o], fy = force[o + 1], fz = force[o + 2];
                parentJx += fx * h;
                parentJy += fy * h;
                parentJz += fz * h;
                const rx = pos[o] - pComX, ry = pos[o + 1] - pComY, rz = pos[o + 2] - pComZ;
                parentLx += (ry * fz - rz * fy) * h;
                parentLy += (rz * fx - rx * fz) * h;
                parentLz += (rx * fy - ry * fx) * h;
            }

            // 6. Symplectic diagonal-implicit update for all free vertices
            for (let i = 0; i < this.nVerts; i++) {
                if (anchored[i]) continue;
                const o = 3 * i;
                const denom = mass[i] + h * cDiag[i] + h * h * kDiag[i];
                const invD = h / denom;
                vel[o] += force[o] * invD;
                vel[o + 1] += force[o + 1] * invD;
                vel[o + 2] += force[o + 2] * invD;
                pos[o] += vel[o] * h;
                pos[o + 1] += vel[o + 1] * h;
                pos[o + 2] += vel[o + 2] * h;
            }

            totalHystEnergy += stepHystW * h;
            elasticE = stepElasticE;
            contactCountLast = subContactNodes;
        }

        // Compute kinetic energy & indentation telemetry relative to parent pose at end of step
        let kinE = 0;
        for (let i = 0; i < this.nVerts; i++) {
            const o = 3 * i;
            kinE += 0.5 * mass[i] * (vel[o] * vel[o] + vel[o + 1] * vel[o + 1] + vel[o + 2] * vel[o + 2]);
        }

        const outNormWorld = new Float64Array(3);
        rotateByQuat(pQ, this.outerNormalLocal, outNormWorld);
        const endPx = pBaseX + pVx * dt, endPy = pBaseY + pVy * dt, endPz = pBaseZ + pVz * dt;
        let maxInd = 0;
        let sumInd = 0;
        for (let k = 0; k < this.outerSurfaceIndices.length; k++) {
            const idx = this.outerSurfaceIndices[k];
            const o = 3 * idx;
            tmp[0] = this.restLocal[o];
            tmp[1] = this.restLocal[o + 1];
            tmp[2] = this.restLocal[o + 2];
            rotateByQuat(pQ, tmp, tmp);
            const restWx = endPx + tmp[0], restWy = endPy + tmp[1], restWz = endPz + tmp[2];
            // Positive indentation = inward deflection (opposite outer normal)
            const ind = -((pos[o] - restWx) * outNormWorld[0] + (pos[o + 1] - restWy) * outNormWorld[1] + (pos[o + 2] - restWz) * outNormWorld[2]);
            if (ind > maxInd) maxInd = ind;
            if (ind > 0) sumInd += ind;
        }

        const invDt = 1.0 / dt;
        const reactionsOnBodies = {};
        for (const pb of proxies) {
            if (pb.touched && (pb.jx !== 0 || pb.jy !== 0 || pb.jz !== 0 || pb.lx !== 0 || pb.ly !== 0 || pb.lz !== 0)) {
                reactionsOnBodies[pb.id] = [
                    pb.jx * invDt, pb.jy * invDt, pb.jz * invDt,
                    pb.lx * invDt, pb.ly * invDt, pb.lz * invDt,
                ];
            }
        }
        const reactionOnParent = [
            parentJx * invDt, parentJy * invDt, parentJz * invDt,
            parentLx * invDt, parentLy * invDt, parentLz * invDt,
        ];

        this.elasticEnergyJ = Math.max(0, elasticE);
        this.kineticEnergyJ = kinE;
        this.hysteresisPowerW = totalHystEnergy * invDt;
        this.maxIndentationM = maxInd;
        this.meanIndentationM = this.outerSurfaceIndices.length > 0 ? sumInd / this.outerSurfaceIndices.length : 0;
        this.contactNodeCount = contactCountLast;
        this.lastReactionOnParent = reactionOnParent;
        this.lastReactionsOnBodies = reactionsOnBodies;
        this.netMomentumError = momentumErrSum / nSub;

        return {
            reactionsOnBodies,
            reactionOnParent,
            hysteresisPowerW: this.hysteresisPowerW,
            elasticEnergyJ: this.elasticEnergyJ,
            kineticEnergyJ: this.kineticEnergyJ,
            maxIndentationM: this.maxIndentationM,
            netMomentumError: this.netMomentumError,
        };
    }

    /** Deterministic plain-data snapshot for bit-exact `sim-snapshot.js` round-trips. */
    save() {
        return {
            pos: this.pos.slice(),
            vel: this.vel.slice(),
            initializedToParent: this.initializedToParent,
            muscleActivation: this.muscleActivation,
            elasticEnergyJ: this.elasticEnergyJ,
            kineticEnergyJ: this.kineticEnergyJ,
            hysteresisPowerW: this.hysteresisPowerW,
            maxIndentationM: this.maxIndentationM,
            meanIndentationM: this.meanIndentationM,
            contactNodeCount: this.contactNodeCount,
            lastReactionOnParent: [...this.lastReactionOnParent],
            lastReactionsOnBodies: Object.fromEntries(
                Object.entries(this.lastReactionsOnBodies).map(([k, v]) => [k, [...v]])
            ),
            netMomentumError: this.netMomentumError,
        };
    }

    load(state) {
        if (!state) return;
        this.pos.set(state.pos);
        this.vel.set(state.vel);
        this.initializedToParent = !!state.initializedToParent;
        this.setMuscleActivation(state.muscleActivation ?? 0);
        this.elasticEnergyJ = Number(state.elasticEnergyJ) || 0;
        this.kineticEnergyJ = Number(state.kineticEnergyJ) || 0;
        this.hysteresisPowerW = Number(state.hysteresisPowerW) || 0;
        this.maxIndentationM = Number(state.maxIndentationM) || 0;
        this.meanIndentationM = Number(state.meanIndentationM) || 0;
        this.contactNodeCount = Number(state.contactNodeCount) || 0;
        this.lastReactionOnParent = Array.isArray(state.lastReactionOnParent) ? [...state.lastReactionOnParent] : [0, 0, 0, 0, 0, 0];
        this.lastReactionsOnBodies = {};
        if (state.lastReactionsOnBodies) {
            for (const [k, v] of Object.entries(state.lastReactionsOnBodies)) {
                this.lastReactionsOnBodies[k] = [...v];
            }
        }
        this.netMomentumError = Number(state.netMomentumError) || 0;
    }
}

// ============================================================================
// 4. Bidirectional Electromechanical Back-EMF & Thermal Winding Model
// ============================================================================

/**
 * Exact DC / BLDC electromechanical drive equation with back-EMF, thermal copper
 * resistance R(T) = R_0 * (1 + alpha_Cu * (T - T_0)), bus voltage sag, and exact
 * electrical-to-mechanical + Joule power balance:
 *   P_elec = V_eff * I === tau * omega + I^2 * R(T) = P_mech + P_Joule
 * (exact to floating-point precision when k_t === k_e in SI units).
 */
export function computeElectromechanicalTorque({
    busVoltageV = 48.0,
    angularVelocityRadS = 0.0,
    requestedTorqueNm = null,
    kt = 0.12,
    ke = null,
    resistance0Ohm = 0.5,
    temperatureK = DEFAULT_REF_TEMP_K,
    refTempK = DEFAULT_REF_TEMP_K,
    tempCoeffPerK = COPPER_ALPHA_PER_K,
    maxCurrentA = 40.0,
    gearRatio = 1.0,
} = {}) {
    const Vbus = Math.max(0, Number(busVoltageV) || 0);
    const omega = Number(angularVelocityRadS) || 0;
    const N = Math.max(1e-6, Number(gearRatio) || 1.0);
    const kT = Math.max(1e-9, Number(kt) || 0.12);
    const kE = ke !== null && ke !== undefined ? Math.max(0, Number(ke)) : kT;
    const R0 = Math.max(1e-9, Number(resistance0Ohm) || 0.5);
    const T = Number(temperatureK) || DEFAULT_REF_TEMP_K;
    const T0 = Number(refTempK) || DEFAULT_REF_TEMP_K;
    const alpha = Number(tempCoeffPerK ?? COPPER_ALPHA_PER_K);
    const iMax = Math.max(0, Number(maxCurrentA) || 40.0);

    // Copper winding resistance R(T) = R_0 * (1 + alpha_Cu * (T - T_0))
    const resistanceOhm = Math.max(1e-6, R0 * (1.0 + alpha * (T - T0)));
    const omegaMotor = N * omega;
    const backEmfV = kE * omegaMotor;

    let appliedVoltageV;
    if (requestedTorqueNm !== null && requestedTorqueNm !== undefined && Number.isFinite(requestedTorqueNm)) {
        const desiredCurrent = requestedTorqueNm / (N * kT);
        const desiredVoltage = desiredCurrent * resistanceOhm + backEmfV;
        appliedVoltageV = clamp(desiredVoltage, -Vbus, Vbus);
    } else {
        appliedVoltageV = Vbus;
    }

    const rawCurrentA = (appliedVoltageV - backEmfV) / resistanceOhm;
    const currentA = clamp(rawCurrentA, -iMax, iMax);

    // Effective terminal voltage (equals appliedVoltageV unless current controller buck-limits I to +-I_max)
    const effectiveVoltageV = currentA * resistanceOhm + backEmfV;
    const torqueNm = N * kT * currentA;

    const powerElecW = effectiveVoltageV * currentA;
    const powerJouleW = currentA * currentA * resistanceOhm;
    const powerMechW = torqueNm * omega;
    const powerBalanceErrorW = Math.abs(powerElecW - (powerMechW + powerJouleW));

    const stallCurrentA = Math.min(iMax, Vbus / resistanceOhm);
    const stallTorqueNm = N * kT * stallCurrentA;
    const noLoadSpeedRadS = kE > 1e-12 ? Vbus / (N * kE) : Infinity;

    return {
        busVoltageV: Vbus,
        appliedVoltageV: effectiveVoltageV,
        backEmfV,
        resistanceOhm,
        currentA,
        torqueNm,
        stallTorqueNm,
        noLoadSpeedRadS,
        powerElecW,
        powerMechW,
        powerJouleW,
        powerBalanceErrorW,
    };
}

// ============================================================================
// 5. Thermal-Friction-Viscosity Constitutive Laws
// ============================================================================

/**
 * Temperature-dependent friction coefficient mu(T) for elastomers (grip bell curve + softening)
 * or thermal softening / brake fade surfaces.
 */
export function evaluateThermalFriction(T_K, spec) {
    const mu0 = Math.max(0.01, Number(spec.mu0 ?? 0.5));
    const muMin = Math.max(0.005, Number(spec.muMin ?? 0.05));
    const muMax = Math.max(muMin, Number(spec.muMax ?? 2.0));
    const T0 = Number(spec.refTempK ?? DEFAULT_REF_TEMP_K);
    const model = spec.tempModel ?? 'thermal_softening';

    let mu;
    if (model === 'elastomer_grip') {
        // Rubber/elastomer thermal grip curve: rises toward optimal grip temp T_opt, then softens above T_opt
        const tOpt = Number(spec.optimalTempK ?? (T0 + 35.0));
        const sigma = Math.max(1.0, Number(spec.gripWidthK ?? 25.0));
        const gripGain = Number(spec.gripGain ?? 0.45);
        const softenRate = Number(spec.softenRatePerK ?? 0.006);
        const z = (T_K - tOpt) / sigma;
        const z0 = (T0 - tOpt) / sigma;
        const bell = Math.exp(-0.5 * z * z) - Math.exp(-0.5 * z0 * z0);
        const overheat = Math.max(0, T_K - tOpt);
        mu = mu0 * (1.0 + gripGain * bell - softenRate * overheat);
    } else if (model === 'thermal_hardening' || model === 'grip_increase') {
        const coeff = Number(spec.tempCoeffPerK ?? 0.01);
        mu = mu0 * (1.0 + coeff * (T_K - T0));
    } else {
        // 'thermal_softening' / 'brake_fade': friction drops as interface heats up
        const coeff = Math.max(0, Number(spec.tempCoeffPerK ?? 0.012));
        mu = mu0 / (1.0 + coeff * Math.max(0, T_K - T0));
    }
    return clamp(mu, muMin, muMax);
}

/**
 * Andrade exponential fluid viscosity law: eta(T) = eta_0 * exp((E_a / R) * (1/T - 1/T_0)).
 */
export function evaluateAndradeViscosity(T_K, { eta0 = 0.05, activationEnergyJPerMol = 18000.0, refTempK = DEFAULT_REF_TEMP_K } = {}) {
    const T = Math.max(100.0, Number(T_K) || DEFAULT_REF_TEMP_K);
    const T0 = Math.max(100.0, Number(refTempK) || DEFAULT_REF_TEMP_K);
    const exponent = clamp((activationEnergyJPerMol / GAS_CONSTANT_R) * (1.0 / T - 1.0 / T0), -30.0, 30.0);
    return Math.max(1e-9, eta0 * Math.exp(exponent));
}

// ============================================================================
// 6. Helper: Read Real Rapier Contact Manifolds for a Body
// ============================================================================

/**
 * Extract real Rapier contact impulses, contact points, normals, and relative slip velocities
 * acting on `bodyEntry` from the just-completed `world.step()`.
 */
function readBodyRapierContacts(engine, bodyEntry, filterOtherId = null) {
    const results = [];
    if (!engine.world || !bodyEntry) return results;

    const k = engine.k;
    const N = engine.world.numSolverIterations;
    const perSecond = N / (N + 1) / engine.dt;
    const nCol = bodyEntry.rb.numColliders();
    const tmpP = new Float64Array(3);

    for (let ci = 0; ci < nCol; ci++) {
        const col = bodyEntry.rb.collider(ci);
        engine.world.contactPairsWith(col.raw, otherRaw => {
            const otherParent = otherRaw.parent();
            if (!otherParent) return;
            const otherEntry = engine.bodyByHandle.get(otherParent.handle);
            if (!otherEntry || otherEntry === bodyEntry) return;
            if (filterOtherId && otherEntry.id !== filterOtherId) return;

            engine.world.contactPair(col.raw, otherRaw, (m, flipped) => {
                const nPts = m.numContacts();
                if (!nPts) return;
                const ct = col.translation();
                const cq = col.rotation();
                const nv = m.normal();
                // Rapier's m.normal() points from collider1 -> collider2.
                // When flipped === true, collider2 is col.raw, so outward normal from other -> bodyEntry is +nv.
                // When flipped === false, collider1 is col.raw, so outward normal from bodyEntry -> other is +nv.
                const signToBody = flipped ? 1.0 : -1.0;
                const nxToBody = nv.x * signToBody;
                const nyToBody = nv.y * signToBody;
                const nzToBody = nv.z * signToBody;

                let totalImpulseNS = 0;
                let weightedSlip = 0;
                let wx = 0, wy = 0, wz = 0;

                for (let i = 0; i < nPts; i++) {
                    const impRaw = m.contactImpulse(i);
                    const impNS = Math.max(0, impRaw / k);
                    if (!(impNS > 0)) continue;
                    const lp = flipped ? m.localContactPoint2(i) : m.localContactPoint1(i);
                    tmpP[0] = lp.x / k; tmpP[1] = lp.y / k; tmpP[2] = lp.z / k;
                    rotateByQuat(cq, tmpP, tmpP);
                    const px = ct.x + tmpP[0], py = ct.y + tmpP[1], pz = ct.z + tmpP[2];

                    const va = bodyEntry.rb.velocityAtPoint({ x: px, y: py, z: pz });
                    const vb = otherEntry.rb.velocityAtPoint({ x: px, y: py, z: pz });
                    const rx = va.x - vb.x, ry = va.y - vb.y, rz = va.z - vb.z;
                    const vAlong = rx * nxToBody + ry * nyToBody + rz * nzToBody;
                    const vSlip = Math.hypot(rx - vAlong * nxToBody, ry - vAlong * nyToBody, rz - vAlong * nzToBody);

                    totalImpulseNS += impNS;
                    weightedSlip += impNS * vSlip;
                    wx += impNS * px;
                    wy += impNS * py;
                    wz += impNS * pz;
                }

                if (totalImpulseNS > 0) {
                    const normalForceN = totalImpulseNS * perSecond;
                    const effImpulseNS = normalForceN * engine.dt;
                    results.push({
                        otherEntry,
                        normalImpulseNS: effImpulseNS,
                        normalForceN,
                        slipSpeedMS: weightedSlip / totalImpulseNS,
                        normalToBody: [nxToBody, nyToBody, nzToBody],
                        normalToOther: [-nxToBody, -nyToBody, -nzToBody],
                        point: [wx / totalImpulseNS, wy / totalImpulseNS, wz / totalImpulseNS],
                    });
                }
            });
        });
    }
    return results;
}

// ============================================================================
// 7. Bidirectional Rigid <-> Structural Vibration Compliance Step
// ============================================================================

/**
 * Exact modal mechanical energy of a `StructuralVibrationEngine` structure:
 *   E_modal = sum_k (0.5 * M_k * v_k^2 + 0.5 * K_k * q_k^2)
 */
function structureModalEnergyJ(struct) {
    let E = 0;
    for (let i = 0; i < struct.modes.length; i++) {
        const m = struct.modes[i];
        E += 0.5 * m.M * m.v * m.v + 0.5 * m.K * m.q * m.q;
    }
    return E;
}

/**
 * Step a single modal oscillator exactly over `h` with constant generalized force `F`
 * and return exact continuous external work `W_ext = F * (q_1 - q_0)`.
 */
function stepModalModeExact(mode, forceN, h) {
    const q0 = mode.q;
    const v0 = mode.v;
    const M = mode.M;
    const K = mode.K;
    const C = mode.C;
    const wn = mode.omega;
    const zeta = mode.zeta;
    const qEq = forceN / K;
    const u0 = q0 - qEq;

    if (u0 === 0 && v0 === 0 && forceN === 0) {
        mode.a = 0;
        return 0;
    }

    let u1, v1;
    if (zeta < 0.999999) {
        const alpha = zeta * wn;
        const wd = mode.omegaD;
        const decay = Math.exp(-alpha * h);
        const theta = wd * h;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        const aOverWd = alpha / wd;
        u1 = decay * (u0 * (c + aOverWd * s) + v0 * (s / wd));
        v1 = decay * (-u0 * ((wn * wn) / wd) * s + v0 * (c - aOverWd * s));
    } else if (zeta <= 1.000001) {
        const decay = Math.exp(-wn * h);
        const c2 = v0 + wn * u0;
        u1 = decay * (u0 + c2 * h);
        v1 = decay * (c2 - wn * (u0 + c2 * h));
    } else {
        const disc = wn * Math.sqrt(zeta * zeta - 1.0);
        const r1 = -zeta * wn + disc;
        const r2 = -zeta * wn - disc;
        const c1 = (v0 - r2 * u0) / (r1 - r2);
        const c2 = u0 - c1;
        const e1 = Math.exp(r1 * h);
        const e2 = Math.exp(r2 * h);
        u1 = c1 * e1 + c2 * e2;
        v1 = c1 * r1 * e1 + c2 * r2 * e2;
    }

    const q1 = qEq + u1;
    mode.q = q1;
    mode.v = v1;
    mode.a = (forceN - C * v1 - K * q1) / M;
    return forceN * (q1 - q0);
}

/**
 * Compute modal surface displacement u_modal and velocity u_dot_modal at the contact patch.
 */
function structureContactPatchKinematics(struct) {
    let ux = 0, uy = 0, uz = 0;
    let vx = 0, vy = 0, vz = 0;
    for (let i = 0; i < struct.modes.length; i++) {
        const m = struct.modes[i];
        const phi = m.tipPhi;
        ux += phi * m.q * m.axis[0];
        uy += phi * m.q * m.axis[1];
        uz += phi * m.q * m.axis[2];
        vx += phi * m.v * m.axis[0];
        vy += phi * m.v * m.axis[1];
        vz += phi * m.v * m.axis[2];
    }
    return {
        disp: [ux, uy, uz],
        vel: [vx, vy, vz],
    };
}

/**
 * Bidirectional Rigid <-> Structural Vibration Compliance Step with Strict Discrete Passivity.
 *
 * Forward: real Rapier contact impulses + actuator torques excite modal oscillators.
 * Backward: derives passive mechanical impedance contact reaction impulse back onto the
 * contacting dynamic Rapier body AND base reaction wrench onto a dynamic host mount.
 * Verifies E_tot(k+1) - E_tot(k) <= W_ext(k) + eps at EVERY coupled substep.
 */
export function stepRigidVibrationBidirectional({
    struct,
    contacts,
    actuatorExcitationN = 0,
    couplingGain = 1.0,
    impedanceAlpha = 0.85,
    dt,
    substeps = 8,
    passivityTol = 1e-9,
}) {
    const nSub = Math.max(1, Math.floor(substeps));
    const h = dt / nSub;
    const alpha = clamp(Number(impedanceAlpha) || 0.85, 0.05, 1.0);
    const gain = clamp(Number(couplingGain) || 1.0, 0.0, 2.0);

    // Effective modal inverse mass along unit normal n: sum_k (phi_k * (axis_k . n))^2 / M_k
    const modalInvMassAlong = (nx, ny, nz) => {
        let invM = 0;
        for (let i = 0; i < struct.modes.length; i++) {
            const m = struct.modes[i];
            const proj = m.tipPhi * (m.axis[0] * nx + m.axis[1] * ny + m.axis[2] * nz);
            invM += (proj * proj) / m.M;
        }
        return invM;
    };

    const feedbackImpulses = []; // { bodyEntry, impulse: [jx, jy, jz], point }
    let passivityViolations = 0;
    let totalWorkExtJ = 0;
    let totalAbsorbedEnergyJ = 0;

    // 1. Advance modal structure under real contact impact forces + actuator harmonics
    const E0 = structureModalEnergyJ(struct);

    // Aggregate impedance-matched contact force acting ON the structure (along normalToBody = into mount).
    // In a real 2-body compliant impact, the mount yields with effective modal mass M_eff, transmitting
    // impedanceFactor = M_eff / (m_body + M_eff) of the rigid-wall impulse.
    let fxStruct = 0, fyStruct = 0, fzStruct = 0;
    let availDynamicKE = 0;
    for (let c = 0; c < contacts.length; c++) {
        const ct = contacts[c];
        let impedanceFactor = 1.0;
        if (ct.otherEntry.rb.isDynamic()) {
            const mBody = Math.max(1e-6, ct.otherEntry.rb.mass());
            const vB = ct.otherEntry.rb.linvel();
            const vBn = vB.x * ct.normalToOther[0] + vB.y * ct.normalToOther[1] + vB.z * ct.normalToOther[2];
            if (vBn > 0) availDynamicKE += 0.5 * mBody * vBn * vBn;
            const invMModal = modalInvMassAlong(ct.normalToBody[0], ct.normalToBody[1], ct.normalToBody[2]);
            if (invMModal > 1e-12) {
                const mEff = 1.0 / invMModal;
                impedanceFactor = mEff / (mBody + mEff);
            }
        }
        fxStruct += ct.normalForceN * ct.normalToBody[0] * gain * impedanceFactor;
        fyStruct += ct.normalForceN * ct.normalToBody[1] * gain * impedanceFactor;
        fzStruct += ct.normalForceN * ct.normalToBody[2] * gain * impedanceFactor;
    }

    const qStart = struct.modes.map(m => m.q);
    const vStart = struct.modes.map(m => m.v);

    for (let s = 0; s < nSub; s++) {
        const eBefore = structureModalEnergyJ(struct);
        let wSub = 0;
        for (let i = 0; i < struct.modes.length; i++) {
            const m = struct.modes[i];
            const fProj = (fxStruct * m.axis[0] + fyStruct * m.axis[1] + fzStruct * m.axis[2]) * m.participation
                        + actuatorExcitationN * m.participation;
            wSub += stepModalModeExact(m, fProj, h);
        }
        const eAfter = structureModalEnergyJ(struct);
        totalWorkExtJ += wSub;
        const eps = passivityTol + 1e-11 * Math.max(1.0, eBefore, eAfter, Math.abs(wSub));
        if (eAfter - eBefore > wSub + eps) {
            passivityViolations++;
        }
    }

    // Coupled two-body energy passivity bound: without external actuator power, a passive impact
    // cannot transfer more energy into the modal mount than the contacting body's available kinetic energy.
    let E1 = structureModalEnergyJ(struct);
    let deltaEModal = Math.max(0, E1 - E0);
    if (actuatorExcitationN === 0 && availDynamicKE > 0 && deltaEModal > 0.85 * availDynamicKE) {
        const scale = Math.sqrt((0.85 * availDynamicKE) / deltaEModal);
        for (let i = 0; i < struct.modes.length; i++) {
            const m = struct.modes[i];
            m.q = qStart[i] + (m.q - qStart[i]) * scale;
            m.v = vStart[i] + (m.v - vStart[i]) * scale;
            m.a = -(m.C * m.v + m.K * m.q) / m.M;
        }
        E1 = structureModalEnergyJ(struct);
        deltaEModal = Math.max(0, E1 - E0);
    }

    // Keep FEM nodal model synchronized if generalized_fem
    if (struct.kind === 'generalized_fem' && struct.femModel) {
        for (let i = 0; i < struct.modes.length; i++) {
            struct.femModel.q[i] = struct.modes[i].q;
            struct.femModel.qDot[i] = struct.modes[i].v;
            struct.femModel.qDDot[i] = struct.modes[i].a;
        }
    }

    const patch = structureContactPatchKinematics(struct);

    // 2. TRUE Physical Feedback onto contacting dynamic Rapier bodies (strictly passive 2-port impedance!)
    const totalContactImp = contacts.reduce((acc, c) => acc + (c.otherEntry.rb.isDynamic() ? c.normalImpulseNS : 0), 0);

    for (let c = 0; c < contacts.length; c++) {
        const ct = contacts[c];
        const other = ct.otherEntry;
        if (!other.rb.isDynamic()) continue;

        const mBody = Math.max(1e-6, other.rb.mass());
        const nOut = ct.normalToOther; // unit vector pointing from mount into striker
        const vBody = other.rb.linvel();
        const vBodyN = vBody.x * nOut[0] + vBody.y * nOut[1] + vBody.z * nOut[2];
        const uDotN = patch.vel[0] * nOut[0] + patch.vel[1] * nOut[1] + patch.vel[2] * nOut[2];

        const invMModal = modalInvMassAlong(nOut[0], nOut[1], nOut[2]);
        const mRed = 1.0 / (1.0 / mBody + Math.max(1e-9, invMModal));

        let dJ = 0;
        if (deltaEModal > 1e-12 && totalContactImp > 0 && vBodyN > 1e-6) {
            // Impact compliance energy conservation:
            // Energy absorbed by modal mount during impact MUST be deducted from striker's rebound KE!
            const share = ct.normalImpulseNS / totalContactImp;
            const eBodyBefore = 0.5 * mBody * vBodyN * vBodyN;
            const eDeduct = Math.min(deltaEModal * share, 0.92 * eBodyBefore);
            const vTarget = Math.sqrt(Math.max(0, vBodyN * vBodyN - (2.0 * eDeduct) / mBody));
            const dJEnergy = mBody * (vTarget - vBodyN); // negative (reduces rebound velocity)

            // Also include passive Newtonian impedance coupling along relative normal velocity (uDotN - vBodyN)
            const dJImpedance = alpha * mRed * (uDotN - vBodyN);
            // Take the passive braking impulse (bounded strictly so body kinetic energy never increases above eBodyBefore)
            const candidate = Math.abs(dJEnergy) >= Math.abs(dJImpedance) ? dJEnergy : dJImpedance;
            const vAfter = vBodyN + candidate / mBody;
            const eBodyAfter = 0.5 * mBody * vAfter * vAfter;
            if (eBodyAfter <= eBodyBefore + passivityTol) {
                dJ = candidate;
                totalAbsorbedEnergyJ += Math.max(0, eBodyBefore - eBodyAfter);
            } else {
                dJ = dJEnergy;
                totalAbsorbedEnergyJ += eDeduct;
            }
        } else if (Math.abs(uDotN - vBodyN) > 1e-7 && invMModal > 1e-12) {
            // Active vibration chatter / ring-down pushing a resting or moving contacting body:
            // Exact Newton-passive two-body impulse dJ = alpha * mRed * (uDotN - vBodyN)
            // Applied as +dJ to striker and -dJ to modal structure -> guaranteed dE_body + dE_modal <= 0!
            dJ = alpha * mRed * (uDotN - vBodyN);
            const eBeforeJoint = 0.5 * mBody * vBodyN * vBodyN + structureModalEnergyJ(struct);

            // Equal-and-opposite impulse -dJ on modal structure velocities
            const savedV = struct.modes.map(m => m.v);
            for (let i = 0; i < struct.modes.length; i++) {
                const m = struct.modes[i];
                const proj = m.tipPhi * (m.axis[0] * nOut[0] + m.axis[1] * nOut[1] + m.axis[2] * nOut[2]);
                m.v -= (dJ * proj) / m.M;
            }
            const vAfter = vBodyN + dJ / mBody;
            const eAfterJoint = 0.5 * mBody * vAfter * vAfter + structureModalEnergyJ(struct);
            if (eAfterJoint > eBeforeJoint + passivityTol + 1e-11 * Math.max(1.0, eBeforeJoint)) {
                // Roll back if numerical roundoff violated passivity
                for (let i = 0; i < struct.modes.length; i++) struct.modes[i].v = savedV[i];
                dJ = 0;
            } else if (struct.kind === 'generalized_fem' && struct.femModel) {
                for (let i = 0; i < struct.modes.length; i++) struct.femModel.qDot[i] = struct.modes[i].v;
            }
        }

        if (dJ !== 0) {
            feedbackImpulses.push({
                bodyEntry: other,
                impulse: [dJ * nOut[0], dJ * nOut[1], dJ * nOut[2]],
                scalarImpulseNS: dJ,
                point: ct.point,
            });
        }
    }

    // 3. Base reaction force for dynamic host mounts: F_base = sum_k (K_k q_k + C_k v_k) * axis_k
    let brx = 0, bry = 0, brz = 0;
    for (let i = 0; i < struct.modes.length; i++) {
        const m = struct.modes[i];
        const fBase = m.K * m.q + m.C * m.v;
        brx += fBase * m.axis[0];
        bry += fBase * m.axis[1];
        brz += fBase * m.axis[2];
    }

    return {
        modalEnergyJ: structureModalEnergyJ(struct),
        deltaModalEnergyJ: deltaEModal,
        workExtJ: totalWorkExtJ,
        absorbedEnergyJ: totalAbsorbedEnergyJ,
        patchDispM: patch.disp,
        patchVelMS: patch.vel,
        baseReactionForceN: [brx, bry, brz],
        feedbackImpulses,
        passivityViolations,
    };
}

// ============================================================================
// 8. Bidirectional Thermal <-> Friction <-> Viscosity <-> Wear Step
// ============================================================================

/**
 * Execute one bidirectional thermal-tribology coupling evaluation over `dt`:
 *   Forward: Rapier frictional slip power P_fric = beta * F_t * |v_slip| + extra heat (Joule/hysteresis)
 *            -> implicit Backward-Euler `ThermalNodeModel`
 *   Feedback: live T -> mu(T), Andrade viscosity eta(T), winding resistance R(T), Archard wear.
 */
export function stepThermalFrictionBidirectional({
    thermalModel,
    couplings,
    contactReadings,
    extraPowerByNode = null,
    dt,
}) {
    // 1. Accumulate total thermal power per node from real frictional sliding + extra heat sources
    const powerByNode = new Map();
    for (const [nodeId] of thermalModel.nodes) {
        powerByNode.set(nodeId, 0);
    }
    if (extraPowerByNode) {
        for (const [nodeId, watts] of extraPowerByNode) {
            if (powerByNode.has(nodeId)) {
                powerByNode.set(nodeId, powerByNode.get(nodeId) + Math.max(0, Number(watts) || 0));
            }
        }
    }

    let stepDissipatedThermalJ = 0;

    for (let i = 0; i < couplings.length; i++) {
        const c = couplings[i];
        const reading = contactReadings.get(c.id) ?? { normalForceN: 0, slipSpeedMS: 0 };
        const fn = Math.max(0, reading.normalForceN);
        const vSlip = Math.max(0, reading.slipSpeedMS);

        // Tangential friction force using live temperature-coupled friction muLive
        const ft = c.muLive * fn;
        const pFricTotal = ft * vSlip;
        const pFricNode = c.heatPartition * pFricTotal;

        c.lastNormalForceN = fn;
        c.lastSlipSpeedMS = vSlip;
        c.lastFrictionForceN = ft;
        c.lastHeatPowerW = pFricNode;

        if (powerByNode.has(c.thermalNodeId)) {
            powerByNode.set(c.thermalNodeId, powerByNode.get(c.thermalNodeId) + pFricNode);
        }
        stepDissipatedThermalJ += pFricTotal * dt;

        // Archard wear volume increment: dV = k_wear * Fn * |v_slip| * dt
        if (c.wearCoeff > 0 && fn > 0 && vSlip > 0) {
            const dWear = c.wearCoeff * fn * vSlip * dt;
            c.wearVolumeM3 += dWear;
        }
    }

    // 2. Apply total node powers and advance implicit Backward-Euler ThermalNodeModel
    for (const [nodeId, watts] of powerByNode) {
        thermalModel.setPower(nodeId, watts);
    }
    thermalModel.step(dt);

    // 3. Feedback: update mu(T), Andrade viscosity eta(T), and copper resistance scale R(T)/R0
    let maxDeltaMu = 0;
    for (let i = 0; i < couplings.length; i++) {
        const c = couplings[i];
        const T_K = thermalModel.temperatureK(c.thermalNodeId);
        const newMu = evaluateThermalFriction(T_K, c);
        const deltaMu = Math.abs(newMu - c.muLive);
        if (deltaMu > maxDeltaMu) maxDeltaMu = deltaMu;
        c.temperatureK = T_K;
        c.temperatureC = T_K - KELVIN_OFFSET;
        c.muLive = newMu;
        if (c.fluidViscosity) {
            c.etaLive = evaluateAndradeViscosity(T_K, c.fluidViscosity);
        }
    }

    return {
        stepDissipatedThermalJ,
        maxDeltaMu,
    };
}

// ============================================================================
// 9. Unified Iterative Gauss-Seidel MultiphysicsCoupler
// ============================================================================

export class MultiphysicsCoupler {
    constructor(config = {}, { gravity = [0, 0, -9.81], dt = 1 / 60 } = {}) {
        this.config = config ?? {};
        this.gravity = [Number(gravity[0]) || 0, Number(gravity[1]) || 0, Number(gravity[2]) || -9.81];
        this.dt = dt;

        // Gauss-Seidel iterative relaxation parameters
        const rawIter = config.iterations ?? config.maxIterations ?? 3;
        this.maxIterations = clamp(Math.floor(Number(rawIter) || 3), 1, 16);
        this.tolerance = Math.max(1e-12, Number(config.tolerance ?? 1e-5));
        this.relaxation = clamp(Number(config.relaxation ?? 0.75), 0.1, 1.0);
        this.ambientK = Number(config.ambientK ?? (config.ambientC !== undefined ? config.ambientC + KELVIN_OFFSET : 295.15));

        // 1. Volumetric Soft-Tissue / Elastomer Bodies
        this.softTissues = new Map();
        for (const spec of config.softTissues ?? []) {
            const body = spec instanceof VolumetricSoftTissueBody
                ? spec
                : buildSoftTissuePad({ gravity: this.gravity, ...spec });
            this.softTissues.set(body.id, body);
        }

        // 2. Structural Vibration Engine + Rapier Body Couplings
        this.vibrationEngine = new StructuralVibrationEngine({
            sampleRate: config.sampleRate ?? 48000,
            seed: config.seed ?? 1337,
        });
        this.vibrationCouplings = [];
        for (const spec of config.vibrationStructures ?? []) {
            const id = spec.id;
            if (!id) throw new Error('vibrationStructures entry requires a string id');
            let struct;
            if (spec.fem || spec.meshType || (spec.vertices && spec.tets)) {
                struct = this.vibrationEngine.registerGeneralizedMeshStructure(id, spec.fem ?? spec);
            } else {
                struct = this.vibrationEngine.registerStructure(id, spec);
            }
            if (spec.actuator) {
                this.vibrationEngine.registerActuator(spec.actuator.id ?? `${id}_act`, {
                    structureId: id,
                    ...spec.actuator,
                });
            }
            this.vibrationCouplings.push({
                id,
                struct,
                hostBodyId: spec.hostBodyId ?? spec.bodyId ?? null,
                contactBodyIds: Array.isArray(spec.contactBodyIds) ? [...spec.contactBodyIds] : null,
                couplingGain: Number(spec.couplingGain ?? 1.0),
                impedanceAlpha: Number(spec.impedanceAlpha ?? 0.85),
                substeps: Math.max(1, Math.floor(Number(spec.substeps ?? 8))),
                lastFeedbackImpulseNS: 0,
                lastModalEnergyJ: 0,
                lastPatchDispM: [0, 0, 0],
                lastPatchVelMS: [0, 0, 0],
                lastBaseReactionN: [0, 0, 0],
            });
        }

        // 3. Implicit Thermal RC Network + Thermal-Friction-Viscosity-Wear Couplings
        this.thermalModel = new ThermalNodeModel({ ambientK: this.ambientK });
        for (const nd of config.thermalNodes ?? []) {
            this.thermalModel.addNode(nd.id, nd);
        }
        this.thermalFrictionCouplings = [];
        for (const spec of config.thermalFrictionCouplings ?? []) {
            const id = spec.id ?? `tf_${spec.bodyId}`;
            const thermalNodeId = spec.thermalNodeId ?? `${id}_node`;
            if (!this.thermalModel.nodes.has(thermalNodeId)) {
                this.thermalModel.addNode(thermalNodeId, {
                    capacitanceJPerK: spec.capacitanceJPerK ?? 15.0,
                    temperatureK: spec.temperatureK ?? null,
                    temperatureC: spec.temperatureC ?? null,
                    ambientK: spec.ambientK ?? this.ambientK,
                    ambientConductanceWPerK: spec.ambientConductanceWPerK ?? 0.25,
                    emissivity: spec.emissivity ?? 0,
                    radiativeAreaM2: spec.radiativeAreaM2 ?? 0,
                });
            }
            const initT = this.thermalModel.temperatureK(thermalNodeId);
            const entry = {
                id,
                bodyId: spec.bodyId,
                counterBodyId: spec.counterBodyId ?? null,
                updateCounterBody: !!spec.updateCounterBody,
                thermalNodeId,
                mu0: Number(spec.mu0 ?? 0.5),
                muMin: Number(spec.muMin ?? 0.05),
                muMax: Number(spec.muMax ?? 2.0),
                refTempK: Number(spec.refTempK ?? initT),
                tempModel: spec.tempModel ?? 'thermal_softening',
                tempCoeffPerK: Number(spec.tempCoeffPerK ?? 0.012),
                optimalTempK: spec.optimalTempK !== undefined ? Number(spec.optimalTempK) : (initT + 35.0),
                gripWidthK: Number(spec.gripWidthK ?? 25.0),
                gripGain: Number(spec.gripGain ?? 0.45),
                softenRatePerK: Number(spec.softenRatePerK ?? 0.006),
                heatPartition: clamp(Number(spec.heatPartition ?? 0.5), 0.0, 1.0),
                wearCoeff: Math.max(0, Number(spec.wearCoeff ?? 1e-13)),
                fluidViscosity: spec.fluidViscosity ? { ...spec.fluidViscosity } : null,
                temperatureK: initT,
                temperatureC: initT - KELVIN_OFFSET,
                muLive: 0,
                etaLive: null,
                wearVolumeM3: 0,
                lastNormalForceN: 0,
                lastSlipSpeedMS: 0,
                lastFrictionForceN: 0,
                lastHeatPowerW: 0,
            };
            entry.muLive = evaluateThermalFriction(initT, entry);
            if (entry.fluidViscosity) {
                entry.etaLive = evaluateAndradeViscosity(initT, entry.fluidViscosity);
            }
            this.thermalFrictionCouplings.push(entry);
        }

        // 4. Electromechanical Back-EMF & Winding Thermal Couplings
        this.electromechanicalJoints = new Map();
        for (const spec of config.electromechanicalJoints ?? []) {
            const motorId = spec.motorId ?? spec.id;
            if (!motorId) throw new Error('electromechanicalJoints entry requires motorId or id');
            const thermalNodeId = spec.thermalNodeId ?? null;
            if (thermalNodeId && !this.thermalModel.nodes.has(thermalNodeId)) {
                this.thermalModel.addNode(thermalNodeId, {
                    capacitanceJPerK: spec.capacitanceJPerK ?? 25.0,
                    temperatureK: spec.temperatureK ?? null,
                    temperatureC: spec.temperatureC ?? null,
                    ambientK: spec.ambientK ?? this.ambientK,
                    ambientConductanceWPerK: spec.ambientConductanceWPerK ?? 0.5,
                });
            }
            const initT = thermalNodeId
                ? this.thermalModel.temperatureK(thermalNodeId)
                : Number(spec.temperatureK ?? (spec.temperatureC !== undefined ? spec.temperatureC + KELVIN_OFFSET : DEFAULT_REF_TEMP_K));
            const joint = {
                motorId,
                unit: spec.unit ?? null,
                busVoltageV: Number(spec.busVoltageV ?? 48.0),
                kt: Number(spec.kt ?? 0.12),
                ke: spec.ke !== undefined ? Number(spec.ke) : Number(spec.kt ?? 0.12),
                resistance0Ohm: Number(spec.resistance0Ohm ?? 0.5),
                refTempK: Number(spec.refTempK ?? DEFAULT_REF_TEMP_K),
                tempCoeffPerK: Number(spec.tempCoeffPerK ?? COPPER_ALPHA_PER_K),
                maxCurrentA: Number(spec.maxCurrentA ?? 40.0),
                gearRatio: Number(spec.gearRatio ?? 1.0),
                thermalNodeId,
                temperatureK: initT,
                lastResult: null,
                lastJoulePowerW: 0,
            };
            this.electromechanicalJoints.set(motorId, joint);
        }

        for (const link of config.thermalLinks ?? []) {
            if (link.resistanceKPerW > 0) {
                this.thermalModel.addResistance(link.a, link.b, link.resistanceKPerW);
            } else if (link.conductanceWPerK > 0) {
                this.thermalModel.addConductance(link.a, link.b, link.conductanceWPerK);
            }
        }

        // Extra per-step heat buffer from soft-tissue hysteresis & actuator Joule losses
        this._extraThermalPower = new Map();

        // Authoritative Per-Step Energy / Momentum / Convergence Audit
        this.audit = {
            stepCount: 0,
            iterationsUsed: 0,
            iterationResiduals: [],
            maxInterfaceResidual: 0,
            passivityViolations: 0,
            dissipatedThermalJ: 0,
            elasticEnergyJ: 0,
            modalEnergyJ: 0,
            netMomentumError: 0,
        };
    }

    /** Set muscle activation [0, 1] on a specific volumetric soft-tissue body. */
    setSoftTissueActivation(id, activation) {
        const tissue = this.softTissues.get(id);
        if (!tissue) throw new Error(`Unknown soft tissue "${id}"`);
        tissue.setMuscleActivation(activation);
    }

    /**
     * Electromechanical Back-EMF & Winding Resistance torque limiter called directly inside
     * `SimEngine.applyActuators()` BEFORE torque is applied to Rapier joints.
     */
    limitElectromechanicalTorque(motorId, requestedTorqueNm, angularVelocityRadS, liveBusVoltageV = null, powerScale = 1.0) {
        const j = this.electromechanicalJoints.get(motorId);
        if (!j) return null;

        const T_K = j.thermalNodeId ? this.thermalModel.temperatureK(j.thermalNodeId) : j.temperatureK;
        j.temperatureK = T_K;
        const effBusV = (liveBusVoltageV !== null && liveBusVoltageV !== undefined ? liveBusVoltageV : j.busVoltageV) * clamp(powerScale, 0, 1);

        const res = computeElectromechanicalTorque({
            busVoltageV: effBusV,
            angularVelocityRadS,
            requestedTorqueNm,
            kt: j.kt,
            ke: j.ke,
            resistance0Ohm: j.resistance0Ohm,
            temperatureK: T_K,
            refTempK: j.refTempK,
            tempCoeffPerK: j.tempCoeffPerK,
            maxCurrentA: j.maxCurrentA,
            gearRatio: j.gearRatio,
        });

        j.lastResult = res;
        j.lastJoulePowerW = res.powerJouleW;
        if (j.thermalNodeId && res.powerJouleW > 0) {
            this._extraThermalPower.set(
                j.thermalNodeId,
                (this._extraThermalPower.get(j.thermalNodeId) ?? 0) + res.powerJouleW
            );
        }
        return res;
    }

    /** Apply live temperature-coupled friction mu(T) to Rapier colliders. */
    syncColliders(engine) {
        if (!engine?.bodies) return;
        for (let i = 0; i < this.thermalFrictionCouplings.length; i++) {
            const c = this.thermalFrictionCouplings[i];
            const entry = engine.bodies.get(c.bodyId);
            if (entry) {
                for (let ci = 0; ci < entry.rb.numColliders(); ci++) {
                    entry.rb.collider(ci).setFriction(c.muLive);
                }
            }
            if (c.updateCounterBody && c.counterBodyId) {
                const counter = engine.bodies.get(c.counterBodyId);
                if (counter) {
                    for (let ci = 0; ci < counter.rb.numColliders(); ci++) {
                        counter.rb.collider(ci).setFriction(c.muLive);
                    }
                }
            }
        }
    }

    /**
     * Phase 1 (BEFORE `world.step()`):
     *   - Syncs thermal-friction collider parameters on first step
     *   - Runs iterative Gauss-Seidel soft-tissue <-> rigid-body reaction exchange
     *   - Applies converged soft-tissue reaction forces & torques onto dynamic Rapier bodies
     *     (registered in `engine.pushed` so `engine.unpushBodies()` clears them right after `world.step()`)
     */
    preStep(engine, dt) {
        if (this.audit.stepCount === 0 && this.thermalFrictionCouplings.length > 0) {
            this.syncColliders(engine);
        }
        if (this.softTissues.size === 0) return;

        // Collect current Rapier poses for all bodies once
        const bodySnapshots = new Map();
        for (const entry of engine.bodyList) {
            if (entry.spec.sensor) continue;
            bodySnapshots.set(entry.id, {
                id: entry.id,
                entry,
                shape: entry.spec.shape,
                isDynamic: entry.rb.isDynamic(),
                mass: entry.rb.mass(),
                p: entry.rb.translation(),
                q: entry.rb.rotation(),
                v: entry.rb.linvel(),
                w: entry.rb.angvel(),
                com: entry.rb.worldCom(),
            });
        }

        // Save beginning-of-step soft tissue states for iterative Gauss-Seidel relaxation
        const initialTissueStates = new Map();
        for (const [id, tissue] of this.softTissues) {
            initialTissueStates.set(id, tissue.save());
        }

        const omega = this.relaxation;
        const maxIter = this.maxIterations;
        let prevForceVec = null;
        let finalBodyWrenches = new Map();
        let totalElasticJ = 0;
        let maxMomErr = 0;
        const residuals = [];

        for (let iter = 0; iter < maxIter; iter++) {
            const iterWrenches = new Map(); // bodyId -> [Fx, Fy, Fz, Tx, Ty, Tz]
            const addWrench = (bodyId, w) => {
                if (!bodyId || !w) return;
                const cur = iterWrenches.get(bodyId) ?? [0, 0, 0, 0, 0, 0];
                for (let k = 0; k < 6; k++) cur[k] += w[k];
                iterWrenches.set(bodyId, cur);
            };

            totalElasticJ = 0;
            maxMomErr = 0;

            for (const [id, tissue] of this.softTissues) {
                // Re-start each Gauss-Seidel iteration from exact beginning-of-step state
                if (iter > 0) tissue.load(initialTissueStates.get(id));

                const parentSnap = tissue.parentBodyId ? bodySnapshots.get(tissue.parentBodyId) : null;
                // Build relaxed external body poses (for iter > 0, incorporate relaxed reaction acceleration over dt)
                const externals = [];
                for (const [bid, bSnap] of bodySnapshots) {
                    if (bid === tissue.parentBodyId) continue;
                    if (tissue.collideWith && !tissue.collideWith.includes(bid)) continue;
                    if (iter > 0 && bSnap.isDynamic && finalBodyWrenches.has(bid)) {
                        const rw = finalBodyWrenches.get(bid);
                        const invM = 1.0 / Math.max(1e-6, bSnap.mass);
                        // Midpoint velocity estimate under relaxed interface reaction
                        externals.push({
                            ...bSnap,
                            v: {
                                x: bSnap.v.x + 0.5 * (rw[0] * invM) * dt,
                                y: bSnap.v.y + 0.5 * (rw[1] * invM) * dt,
                                z: bSnap.v.z + 0.5 * (rw[2] * invM) * dt,
                            },
                        });
                    } else {
                        externals.push(bSnap);
                    }
                }

                const res = tissue.step(dt, {
                    parentPose: parentSnap,
                    externalBodies: externals,
                    gravity: engine.gravity,
                });

                totalElasticJ += res.elasticEnergyJ;
                if (res.netMomentumError > maxMomErr) maxMomErr = res.netMomentumError;

                if (tissue.parentBodyId && parentSnap?.isDynamic) {
                    addWrench(tissue.parentBodyId, res.reactionOnParent);
                }
                for (const [bid, w] of Object.entries(res.reactionsOnBodies)) {
                    const target = bodySnapshots.get(bid);
                    if (target?.isDynamic) addWrench(bid, w);
                }
            }

            // Relax interface wrenches with Gauss-Seidel under-relaxation omega and measure residual
            let resNormSq = 0;
            const nextWrenches = new Map();
            const allIds = new Set([...iterWrenches.keys(), ...finalBodyWrenches.keys()]);
            for (const bid of allIds) {
                const rawW = iterWrenches.get(bid) ?? [0, 0, 0, 0, 0, 0];
                const oldW = finalBodyWrenches.get(bid) ?? [0, 0, 0, 0, 0, 0];
                const blended = new Array(6);
                for (let k = 0; k < 6; k++) {
                    blended[k] = iter === 0 ? rawW[k] : (1.0 - omega) * oldW[k] + omega * rawW[k];
                    const diff = blended[k] - oldW[k];
                    resNormSq += diff * diff;
                }
                nextWrenches.set(bid, blended);
            }

            const residual = Math.sqrt(resNormSq);
            if (iter > 0 || maxIter === 1) residuals.push(residual);
            finalBodyWrenches = nextWrenches;
            prevForceVec = nextWrenches;

            if (iter > 0 && residual < this.tolerance) {
                break;
            }
        }

        // Accumulate soft-tissue viscoelastic hysteresis heat into thermal nodes
        for (const tissue of this.softTissues.values()) {
            if (tissue.thermalNodeId && tissue.hysteresisPowerW > 0) {
                this._extraThermalPower.set(
                    tissue.thermalNodeId,
                    (this._extraThermalPower.get(tissue.thermalNodeId) ?? 0) + tissue.hysteresisPowerW
                );
            }
            this.audit.dissipatedThermalJ += tissue.hysteresisPowerW * dt;
        }

        // Apply converged reaction forces & torques onto dynamic Rapier bodies (cleared in engine.unpushBodies)
        for (const [bid, w] of finalBodyWrenches) {
            const entry = engine.bodies.get(bid);
            if (!entry || !entry.rb.isDynamic()) continue;
            if (!w[0] && !w[1] && !w[2] && !w[3] && !w[4] && !w[5]) continue;
            const f = { x: w[0], y: w[1], z: w[2] };
            const t = { x: w[3], y: w[4], z: w[5] };
            entry.rb.addForce(f, true);
            entry.rb.addTorque(t, true);
            (engine.pushed ??= []).push({ rb: entry.rb, f, t });
        }

        this.audit.elasticEnergyJ = totalElasticJ;
        this.audit.netMomentumError = maxMomErr;
        this._preResiduals = residuals;
        this._preIters = Math.max(1, residuals.length);
    }

    /**
     * Phase 2 (AFTER `world.step()`):
     *   - Reads real Rapier contact manifolds (impulses, slip speeds, normals)
     *   - Executes bidirectional Rigid <-> Structural Vibration compliance feedback onto Rapier bodies
     *   - Executes iterative Gauss-Seidel Thermal <-> Friction <-> Viscosity <-> Wear loop
     *     updating live Rapier collider friction mu(T)
     *   - Updates passivity & convergence audit telemetry
     */
    postStep(engine, dt) {
        const postResiduals = [];
        let postIters = 1;

        // 1. Bidirectional Rigid <-> Structural Vibration Compliance Coupling
        let totalModalEnergyJ = 0;
        if (this.vibrationCouplings.length > 0) {
            for (let vi = 0; vi < this.vibrationCouplings.length; vi++) {
                const vc = this.vibrationCouplings[vi];
                const hostEntry = vc.hostBodyId ? engine.bodies.get(vc.hostBodyId) : null;
                let contacts = hostEntry ? readBodyRapierContacts(engine, hostEntry) : [];
                if (vc.contactBodyIds) {
                    contacts = contacts.filter(c => vc.contactBodyIds.includes(c.otherEntry.id));
                }

                const res = stepRigidVibrationBidirectional({
                    struct: vc.struct,
                    contacts,
                    couplingGain: vc.couplingGain,
                    impedanceAlpha: vc.impedanceAlpha,
                    dt,
                    substeps: vc.substeps,
                });

                // Apply REAL passive compliance reaction impulses directly onto dynamic Rapier bodies!
                let sumImp = 0;
                for (let fi = 0; fi < res.feedbackImpulses.length; fi++) {
                    const fb = res.feedbackImpulses[fi];
                    fb.bodyEntry.rb.applyImpulse(
                        { x: fb.impulse[0], y: fb.impulse[1], z: fb.impulse[2] },
                        true
                    );
                    sumImp += Math.abs(fb.scalarImpulseNS);
                }

                // If host mount is dynamic, apply passive base reaction impulse
                if (hostEntry && hostEntry.rb.isDynamic()) {
                    const br = res.baseReactionForceN;
                    if (br[0] || br[1] || br[2]) {
                        hostEntry.rb.applyImpulse(
                            { x: -br[0] * dt, y: -br[1] * dt, z: -br[2] * dt },
                            true
                        );
                    }
                }

                vc.lastFeedbackImpulseNS = sumImp;
                vc.lastModalEnergyJ = res.modalEnergyJ;
                vc.lastPatchDispM = res.patchDispM;
                vc.lastPatchVelMS = res.patchVelMS;
                vc.lastBaseReactionN = res.baseReactionForceN;
                totalModalEnergyJ += res.modalEnergyJ;
                this.audit.passivityViolations += res.passivityViolations;
            }
            this.vibrationEngine.time += dt;
        }
        this.audit.modalEnergyJ = totalModalEnergyJ;

        // 2. Iterative Gauss-Seidel Thermal <-> Friction <-> Viscosity <-> Winding Resistance Coupling
        if (this.thermalFrictionCouplings.length > 0 || this.thermalModel.nodes.size > 0) {
            const contactReadings = new Map();
            for (let i = 0; i < this.thermalFrictionCouplings.length; i++) {
                const c = this.thermalFrictionCouplings[i];
                const entry = engine.bodies.get(c.bodyId);
                const contacts = entry ? readBodyRapierContacts(engine, entry, c.counterBodyId) : [];
                let totalFn = 0;
                let weightedSlip = 0;
                for (let ci = 0; ci < contacts.length; ci++) {
                    totalFn += contacts[ci].normalForceN;
                    weightedSlip += contacts[ci].normalForceN * contacts[ci].slipSpeedMS;
                }
                // Fallback slip speed from body velocity if tangential contact speed was quantized
                let slip = totalFn > 0 ? weightedSlip / totalFn : 0;
                if (totalFn > 0 && slip === 0 && entry && entry.rb.isDynamic()) {
                    const v = entry.rb.linvel();
                    slip = Math.hypot(v.x, v.y);
                }
                contactReadings.set(c.id, { normalForceN: totalFn, slipSpeedMS: slip });
            }

            // Save beginning-of-step thermal + tribology state for Gauss-Seidel fixed-point iteration
            const savedTemps = new Map();
            for (const [nid, nd] of this.thermalModel.nodes) {
                savedTemps.set(nid, nd.temperatureK);
            }
            const savedTimeS = this.thermalModel.timeS;
            const savedWear = this.thermalFrictionCouplings.map(c => c.wearVolumeM3);
            const savedMu = this.thermalFrictionCouplings.map(c => c.muLive);

            const omega = this.relaxation;
            const maxIter = this.maxIterations;
            let iterMu = savedMu.slice();
            let lastStepDissJ = 0;

            for (let iter = 0; iter < maxIter; iter++) {
                // Restore start-of-step thermal state before re-solving over [t, t + dt]
                for (const [nid, tK] of savedTemps) {
                    this.thermalModel.nodes.get(nid).temperatureK = tK;
                }
                this.thermalModel.timeS = savedTimeS;
                for (let i = 0; i < this.thermalFrictionCouplings.length; i++) {
                    this.thermalFrictionCouplings[i].wearVolumeM3 = savedWear[i];
                    this.thermalFrictionCouplings[i].muLive = iterMu[i];
                }

                const stepOut = stepThermalFrictionBidirectional({
                    thermalModel: this.thermalModel,
                    couplings: this.thermalFrictionCouplings,
                    contactReadings,
                    extraPowerByNode: this._extraThermalPower,
                    dt,
                });
                lastStepDissJ = stepOut.stepDissipatedThermalJ;

                // Relax mu(T) fixed point: mu^(k+1) = (1 - omega) * mu^(k) + omega * mu_eval(T^(k+1))
                let resSq = 0;
                for (let i = 0; i < this.thermalFrictionCouplings.length; i++) {
                    const rawMu = this.thermalFrictionCouplings[i].muLive;
                    const relaxedMu = (1.0 - omega) * iterMu[i] + omega * rawMu;
                    const diff = relaxedMu - iterMu[i];
                    resSq += diff * diff;
                    iterMu[i] = relaxedMu;
                    this.thermalFrictionCouplings[i].muLive = relaxedMu;
                }
                const residual = Math.sqrt(resSq);
                postResiduals.push(residual);
                postIters = iter + 1;
                if (iter > 0 && residual < this.tolerance) {
                    break;
                }
            }

            // Re-evaluate final thermal state cleanly with converged muLive
            for (const [nid, tK] of savedTemps) {
                this.thermalModel.nodes.get(nid).temperatureK = tK;
            }
            this.thermalModel.timeS = savedTimeS;
            for (let i = 0; i < this.thermalFrictionCouplings.length; i++) {
                this.thermalFrictionCouplings[i].wearVolumeM3 = savedWear[i];
                this.thermalFrictionCouplings[i].muLive = iterMu[i];
            }
            const finalOut = stepThermalFrictionBidirectional({
                thermalModel: this.thermalModel,
                couplings: this.thermalFrictionCouplings,
                contactReadings,
                extraPowerByNode: this._extraThermalPower,
                dt,
            });
            lastStepDissJ = finalOut.stepDissipatedThermalJ;
            this.audit.dissipatedThermalJ += lastStepDissJ;

            // TRUE Physical Feedback: write live mu(T) directly to Rapier colliders!
            this.syncColliders(engine);
        }

        // Clear per-step extra thermal buffer
        this._extraThermalPower.clear();

        // Consolidate per-step convergence telemetry
        const combinedResiduals = postResiduals.length >= (this._preResiduals?.length ?? 0)
            ? postResiduals
            : (this._preResiduals ?? []);
        const finalResidual = combinedResiduals.length > 0 ? combinedResiduals[combinedResiduals.length - 1] : 0;

        this.audit.stepCount += 1;
        this.audit.iterationsUsed = Math.max(this._preIters ?? 1, postIters);
        this.audit.iterationResiduals = combinedResiduals;
        this.audit.maxInterfaceResidual = Math.max(this.audit.maxInterfaceResidual, finalResidual);
    }

    /** Convenience unified step (runs preStep + postStep when invoked standalone outside SimEngine). */
    step(engine, dt = this.dt) {
        this.preStep(engine, dt);
        this.postStep(engine, dt);
        return this.state();
    }

    /** Live structured telemetry snapshot for rendering, logging, and verification. */
    state() {
        const softTissues = {};
        for (const [id, t] of this.softTissues) {
            softTissues[id] = {
                nVerts: t.nVerts,
                nTets: t.nTets,
                muscleActivation: t.muscleActivation,
                maxIndentationM: t.maxIndentationM,
                meanIndentationM: t.meanIndentationM,
                contactNodeCount: t.contactNodeCount,
                elasticEnergyJ: t.elasticEnergyJ,
                kineticEnergyJ: t.kineticEnergyJ,
                hysteresisPowerW: t.hysteresisPowerW,
                reactionOnParent: [...t.lastReactionOnParent],
                reactionsOnBodies: Object.fromEntries(
                    Object.entries(t.lastReactionsOnBodies).map(([k, v]) => [k, [...v]])
                ),
                netMomentumError: t.netMomentumError,
                positions: t.pos,
            };
        }

        const vibrationStructures = {};
        for (const vc of this.vibrationCouplings) {
            vibrationStructures[vc.id] = {
                hostBodyId: vc.hostBodyId,
                modalEnergyJ: vc.lastModalEnergyJ,
                feedbackImpulseNS: vc.lastFeedbackImpulseNS,
                patchDispM: [...vc.lastPatchDispM],
                patchVelMS: [...vc.lastPatchVelMS],
                baseReactionN: [...vc.lastBaseReactionN],
                perturbation: this.vibrationEngine.endEffectorPerturbation(vc.id),
            };
        }

        const thermalFriction = {};
        for (const c of this.thermalFrictionCouplings) {
            thermalFriction[c.id] = {
                bodyId: c.bodyId,
                thermalNodeId: c.thermalNodeId,
                temperatureK: c.temperatureK,
                temperatureC: c.temperatureC,
                muLive: c.muLive,
                etaLive: c.etaLive,
                wearVolumeM3: c.wearVolumeM3,
                lastNormalForceN: c.lastNormalForceN,
                lastSlipSpeedMS: c.lastSlipSpeedMS,
                lastFrictionForceN: c.lastFrictionForceN,
                lastHeatPowerW: c.lastHeatPowerW,
            };
        }

        const electromechanical = {};
        for (const [id, j] of this.electromechanicalJoints) {
            electromechanical[id] = {
                temperatureK: j.temperatureK,
                temperatureC: j.temperatureK - KELVIN_OFFSET,
                lastJoulePowerW: j.lastJoulePowerW,
                lastResult: j.lastResult ? { ...j.lastResult } : null,
            };
        }

        return {
            audit: {
                ...this.audit,
                iterationResiduals: [...this.audit.iterationResiduals],
            },
            thermal: this.thermalModel.snapshot(),
            softTissues,
            vibrationStructures,
            thermalFriction,
            electromechanical,
        };
    }

    /** Full deterministic plain-data serialization for bit-exact `sim-snapshot.js` support. */
    save() {
        const softTissues = {};
        for (const [id, t] of this.softTissues) {
            softTissues[id] = t.save();
        }
        const thermalNodes = {};
        for (const [nid, nd] of this.thermalModel.nodes) {
            thermalNodes[nid] = {
                temperatureK: nd.temperatureK,
                powerW: nd.powerW,
            };
        }
        return {
            softTissues,
            vibrationEngine: this.vibrationEngine.save(),
            vibrationCouplings: this.vibrationCouplings.map(vc => ({
                id: vc.id,
                lastFeedbackImpulseNS: vc.lastFeedbackImpulseNS,
                lastModalEnergyJ: vc.lastModalEnergyJ,
                lastPatchDispM: [...vc.lastPatchDispM],
                lastPatchVelMS: [...vc.lastPatchVelMS],
                lastBaseReactionN: [...vc.lastBaseReactionN],
            })),
            thermalTimeS: this.thermalModel.timeS,
            thermalNodes,
            thermalFrictionCouplings: this.thermalFrictionCouplings.map(c => ({
                id: c.id,
                temperatureK: c.temperatureK,
                temperatureC: c.temperatureC,
                muLive: c.muLive,
                etaLive: c.etaLive,
                wearVolumeM3: c.wearVolumeM3,
                lastNormalForceN: c.lastNormalForceN,
                lastSlipSpeedMS: c.lastSlipSpeedMS,
                lastFrictionForceN: c.lastFrictionForceN,
                lastHeatPowerW: c.lastHeatPowerW,
            })),
            electromechanicalJoints: [...this.electromechanicalJoints.values()].map(j => ({
                motorId: j.motorId,
                temperatureK: j.temperatureK,
                lastJoulePowerW: j.lastJoulePowerW,
                lastResult: j.lastResult ? { ...j.lastResult } : null,
            })),
            extraThermalPower: [...this._extraThermalPower.entries()],
            audit: {
                ...this.audit,
                iterationResiduals: [...this.audit.iterationResiduals],
            },
        };
    }

    load(snap) {
        if (!snap) return;
        for (const [id, t] of this.softTissues) {
            if (snap.softTissues?.[id]) t.load(snap.softTissues[id]);
        }
        if (snap.vibrationEngine) {
            this.vibrationEngine.load(snap.vibrationEngine);
        }
        if (Array.isArray(snap.vibrationCouplings)) {
            for (const saved of snap.vibrationCouplings) {
                const vc = this.vibrationCouplings.find(x => x.id === saved.id);
                if (!vc) continue;
                vc.struct = this.vibrationEngine.structures.get(vc.id) ?? vc.struct;
                vc.lastFeedbackImpulseNS = saved.lastFeedbackImpulseNS;
                vc.lastModalEnergyJ = saved.lastModalEnergyJ;
                vc.lastPatchDispM = [...saved.lastPatchDispM];
                vc.lastPatchVelMS = [...saved.lastPatchVelMS];
                vc.lastBaseReactionN = [...saved.lastBaseReactionN];
            }
        }
        this.thermalModel.timeS = Number(snap.thermalTimeS) || 0;
        if (snap.thermalNodes) {
            for (const [nid, st] of Object.entries(snap.thermalNodes)) {
                const nd = this.thermalModel.nodes.get(nid);
                if (nd) {
                    nd.temperatureK = st.temperatureK;
                    nd.powerW = st.powerW;
                }
            }
        }
        if (Array.isArray(snap.thermalFrictionCouplings)) {
            for (const saved of snap.thermalFrictionCouplings) {
                const c = this.thermalFrictionCouplings.find(x => x.id === saved.id);
                if (!c) continue;
                Object.assign(c, {
                    temperatureK: saved.temperatureK,
                    temperatureC: saved.temperatureC,
                    muLive: saved.muLive,
                    etaLive: saved.etaLive,
                    wearVolumeM3: saved.wearVolumeM3,
                    lastNormalForceN: saved.lastNormalForceN,
                    lastSlipSpeedMS: saved.lastSlipSpeedMS,
                    lastFrictionForceN: saved.lastFrictionForceN,
                    lastHeatPowerW: saved.lastHeatPowerW,
                });
            }
        }
        if (Array.isArray(snap.electromechanicalJoints)) {
            for (const saved of snap.electromechanicalJoints) {
                const j = this.electromechanicalJoints.get(saved.motorId);
                if (!j) continue;
                j.temperatureK = saved.temperatureK;
                j.lastJoulePowerW = saved.lastJoulePowerW;
                j.lastResult = saved.lastResult ? { ...saved.lastResult } : null;
            }
        }
        this._extraThermalPower = new Map(snap.extraThermalPower ?? []);
        if (snap.audit) {
            this.audit = {
                ...snap.audit,
                iterationResiduals: [...(snap.audit.iterationResiduals ?? [])],
            };
        }
    }
}
