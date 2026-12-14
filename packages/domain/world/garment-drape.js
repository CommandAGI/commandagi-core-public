// Shared post-skinning stage for the CPU and WebGL renderers. Positions are
// millimetres, particle samples are metres and M holds row-major rotations
// mapping bind to world space (twelve entries per bone).
export function drapeGarments(look, M, clothAt) {
    for (const m of look.meshes) {
        const positions = m.positions;
        // A loose garment hangs where its cloth is: each vertex its four particles' blend and its offset at rest, the
        // offset turned as the body that holds the cloth has turned. The cloth's rings are smoothed round with
        // radius preservation so smoothing removes saw-tooth hems without shrinking the garment inward into the legs.
        const f = m.follow, got = f && clothAt ? clothAt(f.id, 0) : null;
        if (got) {
            const P = new Float64Array(3 * f.count), Q = new Float64Array(3 * f.count), n = f.around, rows = Math.floor(f.count / n);
            for (let i = 0; i < f.count; i++)
                P.set(clothAt(f.id, i), 3 * i);
            for (let r = 0; r < rows; r++) {
                let cx = 0, cy = 0;
                for (let a = 0; a < n; a++) {
                    const idx = 3 * (r * n + a);
                    cx += P[idx];
                    cy += P[idx + 1];
                }
                cx /= n;
                cy /= n;
                for (let a = 0; a < n; a++) {
                    const i = r * n + a, l = r * n + (a + n - 1) % n, rr = r * n + (a + 1) % n;
                    if (r === 0) {
                        Q[3 * i] = P[3 * i];
                        Q[3 * i + 1] = P[3 * i + 1];
                        Q[3 * i + 2] = P[3 * i + 2];
                        continue;
                    }
                    const sx = 0.5 * P[3 * i] + 0.25 * (P[3 * l] + P[3 * rr]);
                    const sy = 0.5 * P[3 * i + 1] + 0.25 * (P[3 * l + 1] + P[3 * rr + 1]);
                    const sz = 0.5 * P[3 * i + 2] + 0.25 * (P[3 * l + 2] + P[3 * rr + 2]);
                    const rRaw = Math.hypot(P[3 * i] - cx, P[3 * i + 1] - cy);
                    const rSm = Math.hypot(sx - cx, sy - cy);
                    const k = rSm > 1e-6 && rRaw > rSm ? rRaw / rSm : 1;
                    Q[3 * i] = cx + (sx - cx) * k;
                    Q[3 * i + 1] = cy + (sy - cy) * k;
                    Q[3 * i + 2] = sz;
                }
            }
            const o = f.slot * 12, R = M.subarray(o, o + 9);
            for (let v = 0, i = 0; v < positions.length; v += 3, i++) {
                if (f.corners[4 * i] < 0)
                    continue;
                let x = 0, y = 0, z = 0;
                for (let q = 0; q < 4; q++) {
                    const c = 3 * f.corners[4 * i + q], w = f.weights[4 * i + q];
                    x += w * Q[c];
                    y += w * Q[c + 1];
                    z += w * Q[c + 2];
                }
                const a = f.offsets[v], b = f.offsets[v + 1], c = f.offsets[v + 2];
                const w = f.freedom?.[i] ?? 1;
                positions[v] += w*(x * 1000 + R[0] * a + R[1] * b + R[2] * c - positions[v]);
                positions[v + 1] += w*(y * 1000 + R[3] * a + R[4] * b + R[5] * c - positions[v+1]);
                positions[v + 2] += w*(z * 1000 + R[6] * a + R[7] * b + R[8] * c - positions[v+2]);
            }
        }
        // Long hair hangs where its strands are: each vertex under the nape at its strand's point and its offset at rest
        // (turned as the head has turned), blended with where the head carries it just under the nape.
        const h = m.strands, gotS = h && clothAt ? clothAt(h.id, 0) : null;
        if (gotS) {
            const o = h.slot * 12, R = M.subarray(o, o + 9);
            for (let v = 0, i = 0; v < positions.length; v += 3, i++) {
                if (h.nodes[2 * i] < 0)
                    continue;
                const a = clothAt(h.id, h.nodes[2 * i]), b = clothAt(h.id, h.nodes[2 * i + 1]), u = h.t[i], w = h.w[i];
                const ox = h.offsets[v], oy = h.offsets[v + 1], oz = h.offsets[v + 2];
                for (let d = 0; d < 3; d++) {
                    const at = (a[d] + u * (b[d] - a[d])) * 1000 + R[3 * d] * ox + R[3 * d + 1] * oy + R[3 * d + 2] * oz;
                    positions[v + d] += w * (at - positions[v + d]);
                }
            }
        }
    }
    // Zero-poke garment-over-skin clearance: ensure no posed torso/pelvis/leg skin vertex (e.g. thigh or knee) pokes
    // outside a loose garment's rendered surface due to chord sag between coarse cloth rings. Arm/hand skin vertices
    // are excluded so hanging arms next to the hips never tent a skirt or jacket hem outward.
    const skinMesh = look.meshes.find(m => m.name === 'skin');
    if (skinMesh) {
        const sp = skinMesh.positions;
        const sIdx = skinMesh.index;
        const armSlots = new Set(look.slots.flatMap((id, si) => (/-(?:upper-arm|forearm|hand)-[lr]$/.test(id) ? [si] : [])));
        for (const m of look.meshes) {
            if (!m.follow || !(clothAt && clothAt(m.follow.id, 0)))
                continue;
            const gp = m.positions;
            let zMin = Infinity, zMax = -Infinity, cx = 0, cy = 0, gn = 0;
            for (let i = 0; i < gp.length; i += 3) {
                // Project the loose panel only. The sleeves and collar are
                // bone-bound and can share a height with the face or knees.
                if (m.follow.corners[4*(i/3)] < 0) continue;
                const z = gp[i + 2];
                if (z < zMin) zMin = z;
                if (z > zMax) zMax = z;
                cx += gp[i];
                cy += gp[i + 1];
                gn++;
            }
            if (!gn || zMax - zMin < 20)
                continue;
            cx /= gn;
            cy /= gn;
            // Bin max torso/leg skin radius over (zBin, angleBin) in mm
            const NZ = 20, NA = 36;
            const skinR = new Float32Array(NZ * NA);
            const zSpan = zMax - zMin + 1e-6;
            for (let i = 0, vi = 0; i < sp.length; i += 3, vi++) {
                if (armSlots.has(sIdx[4 * vi]))
                    continue;
                const z = sp[i + 2];
                if (z < zMin - 20 || z > zMax + 20)
                    continue;
                const dx = sp[i] - cx, dy = sp[i + 1] - cy;
                const r = Math.hypot(dx, dy);
                if (r > 280)
                    continue;
                const zb = Math.max(0, Math.min(NZ - 1, Math.floor(((z - zMin) / zSpan) * NZ)));
                const ang = ((Math.atan2(dy, dx) / (2 * Math.PI)) % 1 + 1) % 1;
                const ab = Math.floor(ang * NA) % NA;
                const idx = zb * NA + ab;
                if (r > skinR[idx])
                    skinR[idx] = r;
            }
            // Dilate 1 bin in z and angle so neighboring garment triangles clear curved thighs smoothly
            const padR = new Float32Array(NZ * NA);
            for (let zb = 0; zb < NZ; zb++)
                for (let ab = 0; ab < NA; ab++) {
                    let mr = 0;
                    for (let dz = -1; dz <= 1; dz++) {
                        const z2 = Math.max(0, Math.min(NZ - 1, zb + dz));
                        for (let da = -1; da <= 1; da++) {
                            const a2 = (ab + da + NA) % NA;
                            const v = skinR[z2 * NA + a2];
                            if (v > mr) mr = v;
                        }
                    }
                    padR[zb * NA + ab] = mr;
                }
            const CLEAR_MM = 8.0;
            for (let i = 0; i < gp.length; i += 3) {
                // Project the loose panel only. The sleeves and collar are
                // bone-bound and can share a height with the face or knees.
                if (m.follow.corners[4*(i/3)] < 0) continue;
                const z = gp[i + 2];
                const dx = gp[i] - cx, dy = gp[i + 1] - cy;
                const r = Math.hypot(dx, dy);
                if (r < 1e-3)
                    continue;
                const zb = Math.max(0, Math.min(NZ - 1, Math.floor(((z - zMin) / zSpan) * NZ)));
                const ang = ((Math.atan2(dy, dx) / (2 * Math.PI)) % 1 + 1) % 1;
                const ab = Math.floor(ang * NA) % NA;
                const minR = padR[zb * NA + ab];
                if (minR > 0 && r < minR + CLEAR_MM) {
                    const w = m.follow.freedom?.[i/3] ?? 1;
                    const s = 1 + w * Math.min(36, minR + CLEAR_MM - r) / r;
                    gp[i] = cx + dx * s;
                    gp[i + 1] = cy + dy * s;
                }
            }
        }
    }
}
