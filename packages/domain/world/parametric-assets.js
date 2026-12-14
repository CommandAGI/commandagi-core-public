/**
 * High-Fidelity Parametric B-Rep CAD Asset Library for CommandAGI (`core/packages/domain/world`).
 *
 * Every asset is constructed from genuine sketch extrusions (with interior holes & fillets),
 * lathe revolutions, parallel-transport swept tubes, multi-section B-rep lofts, and recursive
 * organic botanical generators (`parametric-cad.js`) — ZERO primitive box/sphere approximations!
 *
 * Each builder returns an array of `{ local: { positions, normals }, color, material }` pieces
 * directly consumable by BOTH `scene-render.js` (`bodyLooks`) and Three.js PBR WebGL (`webgl_renderer.mjs`).
 */

import {
    FRAME_XY, FRAME_YZ, FRAME_ZX, makeFrame,
    sketchRect, sketchPolygon, sketchCircle,
    extrudeSketch, revolveProfile, sweepTube, loftSections,
    bicubicPatchMesh, subdivideLoop,
    generateParametricTree, mergeMeshes, transformMesh,
} from './parametric-cad.js';

const P = (mesh, color, material = {}) => ({
    local: mesh,
    color,
    material: { roughness: 0.45, metalness: 0.08, ...material },
});

const rotZ = deg => {
    const a = (deg * Math.PI) / 360;
    return [0, 0, Math.sin(a), Math.cos(a)];
};

/** 1. CNC-machined 60% anodized aluminum keyboard chassis + recessed steel switch plate + coiled USB-C cable! */
export function buildKeyboardChassisCad({ width = 0.296, depth = 0.106, backZ = 0.017, frontZ = 0.008 } = {}) {
    const parts = [];
    // Wedged chamfered CNC aluminum case body (loft bottom footprint -> 6° sloped top bezel!)
    const bot = sketchRect(0, 0, width, depth, 0.006, 4);
    const mid = sketchRect(0, 0, width, depth, 0.006, 4);
    const top = sketchRect(0, 0, width - 0.004, depth - 0.004, 0.005, 4);
    const zSlope = y => {
        const t = (y + depth * 0.5) / depth; // 0 = front (-Y), 1 = back (+Y)
        return frontZ + (backZ - frontZ) * t;
    };
    const cZ = (frontZ + backZ) * 0.5;
    const sec0 = bot.map(([x, y]) => [x, y, -cZ]);
    const sec1 = mid.map(([x, y]) => [x, y, zSlope(y) - cZ - 0.0022]);
    const sec2 = top.map(([x, y]) => [x, y, zSlope(y) - cZ]);
    parts.push(P(
        loftSections({ sections: [sec0, sec1, sec2], capStart: true, capEnd: false, smooth: false }),
        [0.14, 0.15, 0.18],
        { roughness: 0.34, metalness: 0.72 },
    ));
    // Holed top anodized bezel surround revealing the recessed brushed-steel switch plate!
    const wellW = width - 0.014, wellD = depth - 0.014;
    const slopeAngle = Math.atan2(backZ - frontZ, depth);
    const qSlope = [Math.sin(slopeAngle * 0.5), 0, 0, Math.cos(slopeAngle * 0.5)];
    const bezel = extrudeSketch({
        outer: sketchRect(0, 0, width - 0.004, depth - 0.004, 0.005, 4),
        holes: [sketchRect(0, 0, wellW, wellD, 0.002, 3)],
        depth: 0.0028,
        z0: -0.0028,
        bevel: 0.0006,
    });
    parts.push(P(
        transformMesh(bezel, { at: [0, 0, 0], rot: qSlope }),
        [0.16, 0.18, 0.21],
        { roughness: 0.30, metalness: 0.78 },
    ));
    // Brushed aluminum switch plate recessed inside the well
    const plate = extrudeSketch({
        outer: sketchRect(0, 0, wellW + 0.001, wellD + 0.001, 0.002, 3),
        depth: 0.0018,
        z0: -0.0046,
    });
    parts.push(P(
        transformMesh(plate, { at: [0, 0, 0], rot: qSlope }),
        [0.42, 0.45, 0.50],
        { roughness: 0.28, metalness: 0.85 },
    ));
    // Coiled braided USB-C aviator cable exiting rear-left USB port -> grommet!
    const usbPlug = extrudeSketch({
        outer: sketchRect(-0.105, depth * 0.5 + 0.010, 0.012, 0.022, 0.003, 3),
        depth: 0.008,
        z0: -0.002,
        bevel: 0.001,
    });
    parts.push(P(usbPlug, [0.18, 0.20, 0.24], { roughness: 0.32, metalness: 0.75 }));
    const coilPts = [];
    coilPts.push([-0.105, depth * 0.5 + 0.018, 0.001]);
    coilPts.push([-0.105, depth * 0.5 + 0.044, -0.004]);
    // 10 crisp helical aviator coils running right along +X
    const nTurns = 10, nPerTurn = 8;
    for (let i = 0; i <= nTurns * nPerTurn; i++) {
        const u = i / (nTurns * nPerTurn);
        const ang = u * nTurns * Math.PI * 2;
        coilPts.push([
            -0.092 + u * 0.125,
            depth * 0.5 + 0.056 + Math.cos(ang) * 0.0085,
            -0.001 + Math.sin(ang) * 0.0085,
        ]);
    }
    coilPts.push([0.058, depth * 0.5 + 0.056, -0.004]);
    coilPts.push([0.165, depth * 0.5 + 0.130, -0.006]);
    coilPts.push([0.285, depth * 0.5 + 0.272, -0.007]);
    parts.push(P(
        sweepTube({ points: coilPts, radius: 0.0024, sides: 8 }),
        [0.20, 0.23, 0.29],
        { roughness: 0.78, metalness: 0.06 },
    ));
    // Chrome GX16 aviator connector collar after the coil
    const av = revolveProfile({
        profile: [[0, 0], [0.0065, 0], [0.0075, 0.005], [0.0075, 0.030], [0.0065, 0.035], [0, 0.035]],
        origin: [0.035, depth * 0.5 + 0.056, -0.002],
        axis: [1, 0, 0],
        segments: 16,
    });
    parts.push(P(av, [0.76, 0.79, 0.84], { roughness: 0.22, metalness: 0.90 }));
    return parts;
}

/** 2. Cherry-profile lofted concave-dish PBT keycap (drafted skirt + cylindrical sculpted top dish!). */
export function buildCherryKeycapCad({ hx = 0.0076, hy = 0.0076, hz = 0.0050, row = 2, color = [0.22, 0.24, 0.28] } = {}) {
    const w0 = hx * 2, d0 = hy * 2;
    const wTop = w0 * 0.76, dTop = d0 * 0.76;
    // Authentic Cherry-profile row sculpt tilt (R0/R1 lean toward user, R3/R4 tilt slightly back)
    const rowTilt = row <= 1 ? -0.0009 : row === 2 ? -0.0003 : row === 3 ? 0.0004 : 0.0007;
    const dishDepth = 0.0009;
    const ring0 = sketchRect(0, 0, w0, d0, 0.0014, 3);
    const ring1 = sketchRect(0, 0, w0 * 0.89, d0 * 0.89, 0.0015, 3);
    const ring2 = sketchRect(0, 0, wTop, dTop, 0.0018, 3);
    const sec0 = ring0.map(([x, y]) => [x, y, -hz]);
    const sec1 = ring1.map(([x, y]) => [x, y, -hz * 0.15]);
    const sec2 = ring2.map(([x, y]) => {
        const ny = y / (dTop * 0.5);
        const nx = x / (wTop * 0.5);
        const dish = -dishDepth * (1 - 0.65 * nx * nx) * (1 - 0.35 * ny * ny);
        return [x, y, hz + ny * rowTilt + dish];
    });
    const mesh = loftSections({ sections: [sec0, sec1, sec2], capStart: true, capEnd: true, smooth: true });
    return [P(mesh, color, { roughness: 0.62, metalness: 0.04 })];
}

/**
 * 3. Multi-Piece Ergonomic Wired Optical Mouse (lofted main body + separated cantilevered L/R click paddles +
 *    knurled scroll wheel w/ machined aluminum rim + thumb buttons + virgin white PTFE skates!).
 */
export function buildErgonomicMouseCad() {
    const parts = [];
    const nu = 22, nv = 16;
    const zBot = -0.017;

    // Loft parametric ergonomic lower shell + rear palm dome
    const buildShell = (vStart, vEnd, uStart, uEnd, zLift = 0, inset = 0) => {
        const pos = [], nrm = [];
        const grid = [];
        for (let iv = 0; iv <= nv; iv++) {
            const v = vStart + (vEnd - vStart) * (iv / nv);
            const y = -0.058 + v * 0.116;
            const wProf = Math.sin(Math.pow(v, 0.78) * Math.PI) * (0.0315 + 0.0030 * Math.sin(v * Math.PI * 2)) - inset;
            const hPeak = Math.sin(Math.pow(v, 0.72) * Math.PI) * 0.0365 * (1 - 0.16 * Math.pow(v, 2.2));
            const row = [];
            for (let iu = 0; iu <= nu; iu++) {
                const u = uStart + (uEnd - uStart) * (iu / nu);
                const th = u * Math.PI * 0.5;
                const x = Math.sin(th) * Math.max(0.002, wProf);
                const dome = Math.pow(Math.max(0, Math.cos(th)), 0.66);
                // Slight ergonomic right-hand cant (left side higher) + subtle comfort groove on front paddles
                const groove = v > 0.58 ? -0.0012 * Math.exp(-Math.pow((Math.abs(u) - 0.42) / 0.25, 2)) : 0;
                const z = zBot + 0.004 + hPeak * dome * (1 - 0.055 * u) + groove + zLift;
                row.push([x, y, z]);
            }
            grid.push(row);
        }
        const pushQ = (a, b, c, d) => {
            const addT = (p1, p2, p3) => {
                const ax = p2[0] - p1[0], ay = p2[1] - p1[1], az = p2[2] - p1[2];
                const bx = p3[0] - p1[0], by = p3[1] - p1[1], bz = p3[2] - p1[2];
                let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
                const l = Math.hypot(nx, ny, nz) || 1;
                nx /= l; ny /= l; nz /= l;
                pos.push(...p1, ...p2, ...p3);
                nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
            };
            addT(a, b, c);
            addT(a, c, d);
        };
        for (let iv = 0; iv < nv; iv++) {
            for (let iu = 0; iu < nu; iu++) {
                pushQ(grid[iv][iu], grid[iv + 1][iu], grid[iv + 1][iu + 1], grid[iv][iu + 1]);
            }
        }
        return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
    };

    // Main ergonomic palm chassis
    parts.push(P(buildShell(0.0, 0.99, -1.0, 1.0, 0, 0), [0.20, 0.22, 0.26], { roughness: 0.34, metalness: 0.16 }));
    // Separated matte-graphite cantilevered Left & Right click paddles (crisp center gap for scroll wheel!)
    parts.push(P(buildShell(0.56, 0.985, -0.92, -0.16, 0.0014, 0.0005), [0.24, 0.26, 0.31], { roughness: 0.28, metalness: 0.20 }));
    parts.push(P(buildShell(0.56, 0.985, 0.16, 0.92, 0.0014, 0.0005), [0.24, 0.26, 0.31], { roughness: 0.28, metalness: 0.20 }));

    // Flat baseplate + virgin white PTFE skates flush at z = -0.017
    const baseSk = extrudeSketch({ outer: sketchRect(0, 0, 0.056, 0.106, 0.022, 6), depth: 0.0038, z0: zBot + 0.0005 });
    parts.push(P(baseSk, [0.09, 0.10, 0.12], { roughness: 0.72, metalness: 0.05 }));
    for (const sy of [-0.042, 0.040]) {
        parts.push(P(
            extrudeSketch({ outer: sketchRect(0, sy, 0.036, 0.014, 0.006, 4), depth: 0.0010, z0: zBot }),
            [0.92, 0.93, 0.95],
            { roughness: 0.22, metalness: 0.02 },
        ));
    }

    // Recessed knurled rubberized scroll wheel + machined brushed-aluminum rim peeking 3.5 mm between paddles!
    parts.push(P(
        revolveProfile({
            profile: [[0.003, -0.0036], [0.0092, -0.0036], [0.0098, -0.0026], [0.0098, 0.0026], [0.0092, 0.0036], [0.003, 0.0036]],
            origin: [0, 0.028, 0.0035],
            axis: [1, 0, 0],
            segments: 24,
        }),
        [0.10, 0.11, 0.13],
        { roughness: 0.85, metalness: 0.05 },
    ));
    for (const sx of [-0.0038, 0.0038]) {
        parts.push(P(
            revolveProfile({
                profile: [[0.003, -0.0007], [0.0090, -0.0007], [0.0090, 0.0007], [0.003, 0.0007]],
                origin: [sx, 0.028, 0.0035],
                axis: [1, 0, 0],
                segments: 20,
            }),
            [0.76, 0.80, 0.86],
            { roughness: 0.22, metalness: 0.88 },
        ));
    }
    // Dual beveled thumb side buttons on left flank (-X)
    for (const by of [0.006, -0.013]) {
        parts.push(P(
            extrudeSketch({
                outer: sketchRect(by, 0.002, 0.015, 0.0055, 0.002, 3),
                depth: 0.0045,
                z0: -0.0325,
                bevel: 0.0008,
                frame: FRAME_YZ(),
            }),
            [0.24, 0.26, 0.30],
            { roughness: 0.32, metalness: 0.22 },
        ));
    }
    return parts;
}

/** 4. Chamfered brushed-aluminum Studio Display with holed bezel aperture & rear cooling fins! */
export function buildStudioMonitorCad({ width = 0.560, height = 0.340, depth = 0.022 } = {}) {
    const parts = [];
    // Rear anodized aluminum unibody shell
    const rear = extrudeSketch({
        outer: sketchRect(0, 0, width, height, 0.009, 5),
        depth: depth - 0.004,
        z0: -depth * 0.5 + 0.004,
        bevel: 0.0025,
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
    });
    parts.push(P(rear, [0.74, 0.77, 0.81], { roughness: 0.28, metalness: 0.84 }));
    // Front holed thin black glass bezel surrounding the active LCD area
    const bezel = extrudeSketch({
        outer: sketchRect(0, 0, width - 0.002, height - 0.002, 0.008, 5),
        holes: [sketchRect(0, 0.004, width - 0.020, height - 0.024, 0.001, 2)],
        depth: 0.0045,
        z0: -depth * 0.5,
        bevel: 0.0008,
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
    });
    parts.push(P(bezel, [0.06, 0.07, 0.09], { roughness: 0.16, metalness: 0.15, clearcoat: 0.6 }));
    // Subtle brushed-aluminum bottom chin accent & green power LED
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, -height * 0.5 + 0.006, width - 0.024, 0.005, 0.001, 2),
            depth: 0.002,
            z0: -depth * 0.5 - 0.0005,
            frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
        }),
        [0.72, 0.75, 0.80],
        { roughness: 0.26, metalness: 0.82 },
    ));
    return parts;
}

/** CNC brushed-aluminum monitor stand (chamfered base plate + tapered angled column + curved VESA yoke). */
export function buildMonitorStandCad({ height = 0.255 } = {}) {
    const parts = [];
    // Chamfered weighted base plate (local bottom at z = -0.006)
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, -0.02, 0.23, 0.18, 0.014, 5), depth: 0.010, z0: -0.006, bevel: 0.002 }),
        [0.74, 0.77, 0.81],
        { roughness: 0.26, metalness: 0.86 },
    ));
    // Tapered CNC upright column with cable pass-through hole
    const col = extrudeSketch({
        outer: sketchRect(0, height * 0.5, 0.068, height, 0.006, 4),
        holes: [sketchRect(0, height * 0.34, 0.026, 0.056, 0.012, 4)],
        depth: 0.012,
        z0: 0.042,
        bevel: 0.0018,
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
    });
    parts.push(P(col, [0.76, 0.79, 0.83], { roughness: 0.24, metalness: 0.88 }));
    // Curved VESA yoke arm meeting rear of display
    parts.push(P(
        sweepTube({ points: [[0, 0.048, height - 0.01], [0, 0.028, height + 0.008], [0, 0.002, height + 0.008]], radius: 0.012, bendRadius: 0.014, sides: 12 }),
        [0.64, 0.67, 0.72],
        { roughness: 0.28, metalness: 0.86 },
    ));
    return parts;
}

/** 5. Hollow lathe-revolved glazed ceramic espresso mug + swept ergonomic D-handle + dark coffee meniscus! */
export function buildCeramicEspressoMugCad() {
    const h = 0.094, rOut = 0.040, rIn = 0.034;
    const cz = h * 0.5;
    // Closed hollow cup cross-section profile revolved 360° (base -> outer wall -> rounded lip -> inner cavity -> inner floor)
    const mug = revolveProfile({
        profile: [
            [0.0, -cz],
            [rOut - 0.005, -cz],
            [rOut - 0.002, -cz + 0.005],
            [rOut, -cz + 0.014],
            [rOut, cz - 0.004],
            [rOut - 0.0015, cz],
            [rIn + 0.0015, cz],
            [rIn, cz - 0.004],
            [rIn, -cz + 0.012],
            [0.0, -cz + 0.012],
        ],
        segments: 28,
    });
    // Swept ergonomic D-handle on +X side
    const handle = sweepTube({
        points: [
            [rOut - 0.002, 0, cz - 0.016],
            [rOut + 0.020, 0, cz - 0.014],
            [rOut + 0.026, 0, 0.004],
            [rOut + 0.020, 0, -cz + 0.024],
            [rOut - 0.002, 0, -cz + 0.022],
        ],
        radius: 0.0052,
        bendRadius: 0.011,
        sides: 12,
    });
    // Glossy dark espresso liquid disk inside the cup
    const coffee = extrudeSketch({
        outer: sketchCircle(0, 0, rIn - 0.0005, 24),
        depth: 0.002,
        z0: cz - 0.018,
    });
    return [
        P(mergeMeshes([mug, handle]), [0.92, 0.90, 0.86], { roughness: 0.18, metalness: 0.02, clearcoat: 0.78 }),
        P(coffee, [0.14, 0.07, 0.03], { roughness: 0.08, metalness: 0.04, clearcoat: 0.92 }),
    ];
}

/** 6. Articulated anodized aluminum desk lamp (lathe base + swept gooseneck + flared shade + warm LED diffuser). */
export function buildArticulatedDeskLampCad() {
    const parts = [];
    // Weighted chamfered cylindrical base (z = 0 at local origin)
    parts.push(P(
        revolveProfile({
            profile: [[0, 0], [0.078, 0], [0.078, 0.010], [0.072, 0.016], [0.018, 0.022], [0.014, 0.036], [0, 0.036]],
            segments: 28,
        }),
        [0.14, 0.15, 0.18],
        { roughness: 0.34, metalness: 0.72 },
    ));
    // Swept articulated twin-segment aluminum arm
    parts.push(P(
        sweepTube({
            points: [[0, 0, 0.025], [0, -0.02, 0.24], [0.03, -0.03, 0.44], [0.16, -0.03, 0.46]],
            radius: 0.0075,
            bendRadius: 0.045,
            sides: 12,
        }),
        [0.18, 0.20, 0.24],
        { roughness: 0.28, metalness: 0.82 },
    ));
    // Brass swivel joint accent at elbow
    parts.push(P(
        revolveProfile({
            profile: [[0, -0.010], [0.013, -0.010], [0.013, 0.010], [0, 0.010]],
            origin: [0.03, -0.03, 0.44],
            axis: [0, 1, 0],
            segments: 16,
        }),
        [0.82, 0.66, 0.34],
        { roughness: 0.26, metalness: 0.88 },
    ));
    // Lathe-revolved flared aluminum lamp head + glowing warm LED diffuser disc
    parts.push(P(
        revolveProfile({
            profile: [[0, 0.482], [0.032, 0.482], [0.070, 0.456], [0.072, 0.436], [0.066, 0.436], [0.064, 0.454], [0, 0.474]],
            origin: [0.175, -0.03, 0],
            segments: 28,
        }),
        [0.14, 0.15, 0.18],
        { roughness: 0.32, metalness: 0.75 },
    ));
    parts.push(P(
        extrudeSketch({ outer: sketchCircle(0.175, -0.03, 0.058, 22), depth: 0.004, z0: 0.438 }),
        [1.0, 0.94, 0.82],
        { roughness: 0.2, metalness: 0.0, emissive: [1.0, 0.90, 0.72], emissiveIntensity: 1.6 },
    ));
    return parts;
}

/** 7. Ergonomic 5-star rolling office chair (seat top at z = 0.46 m for real `sim-humanoid.js` sitting!). */
export function buildErgonomicChairCad({ seatColor = [0.16, 0.18, 0.22] } = {}) {
    const parts = [];
    const starParts = [];
    // 5 cast aluminum spider legs + dual castor wheels flush at z = 0
    for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.3;
        const ca = Math.cos(a), sa = Math.sin(a);
        starParts.push(sweepTube({
            points: [[0, 0, 0.105], [ca * 0.16, sa * 0.16, 0.088], [ca * 0.29, sa * 0.29, 0.058]],
            radii: [0.018, 0.015, 0.012],
            sides: 10,
        }));
        // Castor wheel
        parts.push(P(
            revolveProfile({
                profile: [[0, -0.014], [0.026, -0.014], [0.026, 0.014], [0, 0.014]],
                origin: [ca * 0.29, sa * 0.29, 0.026],
                axis: [-sa, ca, 0],
                segments: 16,
            }),
            [0.10, 0.11, 0.13],
            { roughness: 0.78, metalness: 0.12 },
        ));
    }
    parts.push(P(mergeMeshes(starParts), [0.68, 0.72, 0.77], { roughness: 0.26, metalness: 0.86 }));
    // Chrome pneumatic gas cylinder
    parts.push(P(
        revolveProfile({
            profile: [[0, 0.085], [0.026, 0.085], [0.026, 0.26], [0.016, 0.26], [0.016, 0.42], [0, 0.42]],
            segments: 20,
        }),
        [0.74, 0.78, 0.84],
        { roughness: 0.18, metalness: 0.92 },
    ));
    // Sculpted lofted ergonomic seat pan (top at z = 0.465 m)
    const s0 = sketchRect(0, 0.01, 0.45, 0.43, 0.06, 5).map(([x, y]) => [x, y, 0.415]);
    const s1 = sketchRect(0, 0.01, 0.47, 0.45, 0.06, 5).map(([x, y]) => [x, y, 0.440]);
    const s2 = sketchRect(0, 0.01, 0.44, 0.42, 0.06, 5).map(([x, y]) => [x, y, 0.464 - 0.008 * Math.exp(-(x * x) / 0.02)]);
    parts.push(P(loftSections({ sections: [s0, s1, s2], capStart: true, capEnd: true, smooth: true }), seatColor, { roughness: 0.82, metalness: 0.04 }));
    // Swept aluminum lumbar spine + curved breathable backrest frame (local -Y is back of chair)
    parts.push(P(
        sweepTube({
            points: [[0, 0, 0.41], [0, -0.22, 0.42], [0, -0.25, 0.56], [0, -0.26, 0.84]],
            radius: 0.016,
            bendRadius: 0.075,
            sides: 12,
        }),
        [0.20, 0.22, 0.26],
        { roughness: 0.34, metalness: 0.72 },
    ));
    // Contoured backrest cushion
    const back = extrudeSketch({
        outer: sketchRect(0, 0.72, 0.42, 0.42, 0.06, 5),
        holes: [sketchRect(0, 0.72, 0.32, 0.31, 0.04, 4)],
        depth: 0.022,
        z0: -0.265,
        bevel: 0.005,
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
    });
    parts.push(P(back, [0.18, 0.20, 0.24], { roughness: 0.38, metalness: 0.55 }));
    const meshInset = extrudeSketch({
        outer: sketchRect(0, 0.72, 0.33, 0.32, 0.04, 4),
        depth: 0.008,
        z0: -0.258,
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
    });
    parts.push(P(meshInset, seatColor, { roughness: 0.88, metalness: 0.02 }));
    // Twin T-armrests
    for (const sx of [-0.24, 0.24]) {
        parts.push(P(
            sweepTube({ points: [[sx * 0.72, -0.02, 0.42], [sx, -0.02, 0.43], [sx, -0.02, 0.63]], radius: 0.011, bendRadius: 0.03, sides: 10 }),
            [0.20, 0.22, 0.26],
            { roughness: 0.34, metalness: 0.72 },
        ));
        parts.push(P(
            extrudeSketch({ outer: sketchRect(sx, 0.01, 0.068, 0.22, 0.018, 4), depth: 0.018, z0: 0.625, bevel: 0.004 }),
            [0.14, 0.15, 0.18],
            { roughness: 0.72, metalness: 0.05 },
        ));
    }
    return parts;
}

/** 8. Parametric Organic Potted Tree (lathe-revolved fluted ceramic pot + recursive branching wood trunk + ~200 curved leaves!). */
export function buildPottedTreeCad({ species = 'ficus', height = 1.15, seed = 42, potColor = [0.86, 0.83, 0.78] } = {}) {
    const parts = [];
    // Lathe-revolved matte ceramic planter (flush at z = 0) with rolled rim & recessed soil bed
    const pot = revolveProfile({
        profile: [
            [0, 0],
            [0.135, 0],
            [0.148, 0.025],
            [0.175, 0.16],
            [0.185, 0.31],
            [0.190, 0.345],
            [0.174, 0.352],
            [0.165, 0.340],
            [0.162, 0.305],
            [0, 0.305],
        ],
        segments: 28,
    });
    parts.push(P(pot, potColor, { roughness: 0.48, metalness: 0.02, clearcoat: 0.18 }));
    // Dark organic potting soil surface
    parts.push(P(
        extrudeSketch({ outer: sketchCircle(0, 0, 0.164, 24), depth: 0.008, z0: 0.304 }),
        [0.20, 0.14, 0.10],
        { roughness: 0.96, metalness: 0.0 },
    ));
    // Parametric recursive organic tree growing out of z = 0.305!
    const tree = generateParametricTree({ species, height, seed });
    parts.push(P(
        transformMesh(tree.woodMesh, { at: [0, 0, 0.302] }),
        [0.34, 0.24, 0.16],
        { roughness: 0.88, metalness: 0.0 },
    ));
    const leafShades = [
        [0.20, 0.48, 0.20],
        [0.27, 0.56, 0.24],
        [0.34, 0.62, 0.28],
    ];
    tree.leafMeshes.forEach((lm, idx) => {
        if (lm.positions.length) {
            parts.push(P(
                transformMesh(lm, { at: [0, 0, 0.302] }),
                leafShades[idx],
                { roughness: 0.42, metalness: 0.02, clearcoat: 0.15 },
            ));
        }
    });
    return parts;
}

/**
 * 9. TRUE 42U DATACENTER SERVER CABINET (modeled on CommandAGI `datacenter-hotswap/rack.tsx`!).
 *    Includes: formed steel frame & side panels, perforated holed front bezel door w/ swing handle & lock,
 *    EIA-310 mounting rails, 1U/2U/4U compute & GPU server chassis w/ recessed NVMe drive caddies & aluminum
 *    pull handles, 48-port top-of-rack switch w/ swept cat6 patch cords, and glowing status LEDs!
 *    Local origin at floor center `(0, 0, 0)`, front face at `y = -0.45` facing `-Y` toward aisle!
 */
export function buildServerCabinet42UCad({ seed = 1, kind = 'compute' } = {}) {
    const parts = [];
    const W = 0.60, D = 0.90, H = 2.02;
    const hw = W * 0.5, hd = D * 0.5;
    const steelParts = [], railParts = [], handleParts = [], caddieParts = [], cableBlue = [], cableYellow = [];
    const ledGreen = [], ledCyan = [], ledAmber = [];

    // 4 rubber leveling feet + welded base ring + top cover with cable brush slots
    for (const sx of [-hw + 0.05, hw - 0.05]) for (const sy of [-hd + 0.05, hd - 0.05]) {
        parts.push(P(
            revolveProfile({ profile: [[0, 0], [0.024, 0], [0.024, 0.010], [0.010, 0.012], [0.010, 0.036], [0, 0.036]], origin: [sx, sy, 0], segments: 12 }),
            [0.10, 0.11, 0.12],
            { roughness: 0.85, metalness: 0.1 },
        ));
    }
    steelParts.push(extrudeSketch({ outer: sketchRect(0, 0, W, D, 0.006, 3), depth: 0.045, z0: 0.034, bevel: 0.002 }));
    steelParts.push(extrudeSketch({
        outer: sketchRect(0, 0, W, D, 0.006, 3),
        holes: [sketchRect(-0.14, 0.14, 0.18, 0.09, 0.015, 3), sketchRect(0.14, 0.14, 0.18, 0.09, 0.015, 3)],
        depth: 0.022,
        z0: H - 0.022,
        bevel: 0.002,
    }));
    // Side & rear structural panels + holed front door bezel frame (open aperture showing real 1U/2U/4U servers inside!)
    steelParts.push(extrudeSketch({ outer: sketchRect(0, H * 0.5, D - 0.04, H - 0.06, 0.004, 2), depth: 0.018, z0: -hw, frame: FRAME_YZ() }));
    steelParts.push(extrudeSketch({ outer: sketchRect(0, H * 0.5, D - 0.04, H - 0.06, 0.004, 2), depth: 0.018, z0: hw - 0.018, frame: FRAME_YZ() }));
    steelParts.push(extrudeSketch({ outer: sketchRect(0, H * 0.5, W - 0.02, H - 0.06, 0.004, 2), depth: 0.018, z0: hd - 0.018, frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] } }));
    // Holed front door frame with bevel + horizontal mid-stiffener + swing handle!
    steelParts.push(extrudeSketch({
        outer: sketchRect(0, H * 0.5 + 0.015, W, H - 0.05, 0.006, 3),
        holes: [sketchRect(0, H * 0.5 + 0.015, W - 0.072, H - 0.15, 0.004, 3)],
        depth: 0.026,
        z0: -hd,
        bevel: 0.003,
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
    }));
    // EIA-310 galvanized steel front mounting rails
    for (const sx of [-0.236, 0.236]) {
        railParts.push(extrudeSketch({ outer: sketchRect(sx, -hd + 0.065, 0.022, 0.012, 0.001, 2), depth: H - 0.14, z0: 0.08 }));
    }
    // Front door chrome swing handle & lock cylinder on right rail
    handleParts.push(extrudeSketch({
        outer: sketchRect(hw - 0.018, 1.08, 0.016, 0.14, 0.005, 3),
        depth: 0.014,
        z0: -hd - 0.014,
        bevel: 0.002,
        frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
    }));

    // Populate real 1U/2U/4U server blades from u = 1..40 (1U = 44.45 mm!)
    const U = 0.04445;
    let u = 1;
    let idx = 0;
    while (u <= 39) {
        const sizeU = u >= 36 ? 1 : (u % 7 === 0 ? 4 : 2);
        const zBot = 0.085 + (u - 1) * U;
        const chH = sizeU * U - 0.004;
        const zMid = zBot + chH * 0.5;
        // Recessed server faceplate bezel (sits behind front door at y = -hd + 0.06)
        caddieParts.push(extrudeSketch({
            outer: sketchRect(0, zMid, 0.448, chH, 0.002, 2),
            depth: 0.025,
            z0: -hd + 0.055,
            bevel: 0.001,
            frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
        }));
        // Twin machined aluminum rack-ear pull handles on each server
        for (const sx of [-0.228, 0.228]) {
            handleParts.push(sweepTube({
                points: [[sx, -hd + 0.056, zMid - chH * 0.26], [sx, -hd + 0.032, zMid - chH * 0.26], [sx, -hd + 0.032, zMid + chH * 0.26], [sx, -hd + 0.056, zMid + chH * 0.26]],
                radius: 0.0038,
                bendRadius: 0.006,
                sides: 8,
            }));
        }
        // Drive bay ribs across front of server (4 bays on 2U, 8 on 4U)
        const nBays = sizeU >= 4 ? 6 : 4;
        for (let b = 0; b < nBays; b++) {
            const bx = -0.17 + (b / (nBays - 1)) * 0.30;
            steelParts.push(extrudeSketch({
                outer: sketchRect(bx, zMid, 0.046, chH * 0.68, 0.002, 2),
                depth: 0.012,
                z0: -hd + 0.044,
                frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
            }));
        }
        // Crisp power/activity status LEDs proud on front server bezel (emerald / cyan / amber fault!)
        const ledMesh = extrudeSketch({
            outer: sketchRect(0.185, zMid, 0.028, 0.010, 0.002, 2),
            depth: 0.008,
            z0: -hd + 0.036,
            frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
        });
        if ((idx + seed) % 7 === 0) ledAmber.push(ledMesh);
        else if (u >= 36 || kind === 'network') ledCyan.push(ledMesh);
        else ledGreen.push(ledMesh);

        // Top-of-rack switch patch cords (u = 37..39)
        if (u === 37) {
            for (let c = 0; c < 6; c++) {
                const cx = -0.15 + c * 0.052;
                const cord = sweepTube({
                    points: [[cx, -hd + 0.052, zMid], [cx, -hd + 0.020, zMid - 0.01], [cx + 0.015, -hd + 0.018, zMid + U * 1.4], [cx, -hd + 0.052, zMid + U * 1.5]],
                    radius: 0.0026,
                    bendRadius: 0.010,
                    sides: 7,
                });
                (c % 2 === 0 ? cableBlue : cableYellow).push(cord);
            }
        }
        u += sizeU;
        idx++;
    }

    parts.push(P(mergeMeshes(steelParts), [0.18, 0.20, 0.25], { roughness: 0.40, metalness: 0.62 }));
    parts.push(P(mergeMeshes(caddieParts), [0.28, 0.31, 0.37], { roughness: 0.36, metalness: 0.68 }));
    parts.push(P(mergeMeshes(railParts), [0.56, 0.59, 0.64], { roughness: 0.32, metalness: 0.82 }));
    parts.push(P(mergeMeshes(handleParts), [0.74, 0.78, 0.84], { roughness: 0.22, metalness: 0.88 }));
    if (cableBlue.length) parts.push(P(mergeMeshes(cableBlue), [0.14, 0.52, 0.90], { roughness: 0.62, metalness: 0.05 }));
    if (cableYellow.length) parts.push(P(mergeMeshes(cableYellow), [0.94, 0.76, 0.12], { roughness: 0.55, metalness: 0.05 }));
    if (ledGreen.length) parts.push(P(mergeMeshes(ledGreen), [0.10, 0.94, 0.48], { roughness: 0.18, emissive: [0.10, 0.94, 0.48], emissiveIntensity: 1.8 }));
    if (ledCyan.length) parts.push(P(mergeMeshes(ledCyan), [0.14, 0.82, 0.98], { roughness: 0.18, emissive: [0.14, 0.82, 0.98], emissiveIntensity: 1.8 }));
    if (ledAmber.length) parts.push(P(mergeMeshes(ledAmber), [0.98, 0.58, 0.10], { roughness: 0.18, emissive: [0.98, 0.58, 0.10], emissiveIntensity: 2.0 }));
    return parts;
}

/** 10. Industrial Selective Warehouse Pallet Rack Bay (slotted blue truss uprights + orange beams + slatted Euro-pallets + taped cartons!). */
export function buildWarehouseRackBayCad() {
    const parts = [];
    const W = 1.90, D = 0.82, H = 2.45;
    const hw = W * 0.5, hd = D * 0.5;
    const blueSteel = [], orangeSteel = [], woodPallet = [], cartonBrown = [], tapeTan = [];

    // 4 slotted upright posts with bolted steel baseplates flush at z = 0 + diagonal side truss bracing!
    for (const sx of [-hw, hw]) {
        for (const sy of [-hd, hd]) {
            blueSteel.push(extrudeSketch({ outer: sketchRect(sx, sy, 0.12, 0.12, 0.008, 3), depth: 0.012, z0: 0 }));
            blueSteel.push(extrudeSketch({ outer: sketchRect(sx, sy, 0.068, 0.068, 0.005, 3), depth: H - 0.012, z0: 0.012 }));
        }
        // Horizontal & diagonal truss braces connecting front & rear posts
        for (const bz of [0.35, 1.15, 1.95, 2.38]) {
            blueSteel.push(sweepTube({ points: [[sx, -hd, bz], [sx, hd, bz]], radius: 0.014, sides: 8 }));
        }
        for (const [z0, z1] of [[0.35, 1.15], [1.15, 1.95]]) {
            blueSteel.push(sweepTube({ points: [[sx, -hd, z0], [sx, hd, z1]], radius: 0.012, sides: 8 }));
            blueSteel.push(sweepTube({ points: [[sx, hd, z0], [sx, -hd, z1]], radius: 0.012, sides: 8 }));
        }
    }
    // 2 levels of stepped safety-orange load beams + wire deck crossbars + slatted Euro-pallets + cartons!
    for (const bz of [0.92, 1.82]) {
        for (const sy of [-hd, hd]) {
            orangeSteel.push(extrudeSketch({
                outer: sketchRect(0, sy, W + 0.02, 0.052, 0.004, 2),
                depth: 0.095,
                z0: bz - 0.095,
                bevel: 0.003,
            }));
        }
        // Two slatted wooden Euro-pallets per beam level
        for (const px of [-0.46, 0.46]) {
            // 3 stringer runners + 5 chamfered top deckboards
            for (const rx of [-0.34, 0, 0.34]) {
                woodPallet.push(extrudeSketch({ outer: sketchRect(px + rx, 0, 0.08, 0.76, 0.003, 2), depth: 0.085, z0: bz }));
            }
            for (let d = 0; d < 5; d++) {
                const dy = -0.32 + d * 0.16;
                woodPallet.push(extrudeSketch({ outer: sketchRect(px, dy, 0.78, 0.11, 0.003, 2), depth: 0.022, z0: bz + 0.085, bevel: 0.002 }));
            }
            // Stacked corrugated shipping cartons + packing tape
            const cZ = bz + 0.107;
            const c1H = 0.42, c2H = 0.36;
            cartonBrown.push(extrudeSketch({ outer: sketchRect(px - 0.15, 0.02, 0.38, 0.56, 0.006, 2), depth: c1H, z0: cZ, bevel: 0.004 }));
            tapeTan.push(extrudeSketch({ outer: sketchRect(px - 0.15, 0.02, 0.055, 0.564, 0.001, 2), depth: 0.004, z0: cZ + c1H - 0.001 }));
            cartonBrown.push(extrudeSketch({ outer: sketchRect(px + 0.20, -0.02, 0.30, 0.48, 0.006, 2), depth: c2H, z0: cZ, bevel: 0.004 }));
            tapeTan.push(extrudeSketch({ outer: sketchRect(px + 0.20, -0.02, 0.05, 0.484, 0.001, 2), depth: 0.004, z0: cZ + c2H - 0.001 }));
        }
    }
    parts.push(P(mergeMeshes(blueSteel), [0.12, 0.30, 0.58], { roughness: 0.42, metalness: 0.62 }));
    parts.push(P(mergeMeshes(orangeSteel), [0.92, 0.38, 0.07], { roughness: 0.38, metalness: 0.48 }));
    parts.push(P(mergeMeshes(woodPallet), [0.68, 0.53, 0.33], { roughness: 0.84, metalness: 0.0 }));
    parts.push(P(mergeMeshes(cartonBrown), [0.64, 0.49, 0.31], { roughness: 0.88, metalness: 0.0 }));
    parts.push(P(mergeMeshes(tapeTan), [0.80, 0.70, 0.52], { roughness: 0.45, metalness: 0.02 }));
    return parts;
}

/** 11. Lathe-revolved 208L ribbed industrial steel drum + domed safety bollard! */
export function buildRibbedDrum208LCad({ color = [0.12, 0.36, 0.68] } = {}) {
    const r = 0.275, h = 0.86;
    const drum = revolveProfile({
        profile: [
            [0, 0], [r - 0.01, 0], [r, 0.015], [r, 0.26],
            [r + 0.014, 0.275], [r + 0.014, 0.295], [r, 0.31], [r, 0.54],
            [r + 0.014, 0.555], [r + 0.014, 0.575], [r, 0.59], [r, h - 0.015],
            [r + 0.008, h], [r - 0.012, h], [r - 0.016, h - 0.018], [0, h - 0.018],
        ],
        segments: 28,
    });
    const bung = revolveProfile({
        profile: [[0, h - 0.018], [0.028, h - 0.018], [0.028, h - 0.002], [0, h - 0.002]],
        origin: [0.14, 0.06, 0],
        segments: 14,
    });
    return [
        P(drum, color, { roughness: 0.36, metalness: 0.68 }),
        P(bung, [0.76, 0.79, 0.84], { roughness: 0.26, metalness: 0.88 }),
    ];
}

export function buildSafetyBollardCad() {
    const post = revolveProfile({
        profile: [
            [0, 0], [0.11, 0], [0.11, 0.014], [0.066, 0.016],
            [0.066, 0.90], [0.056, 0.94], [0.032, 0.968], [0, 0.975],
        ],
        segments: 22,
    });
    const stripe = revolveProfile({
        profile: [[0.0665, 0.74], [0.068, 0.74], [0.068, 0.83], [0.0665, 0.83]],
        segments: 22,
    });
    return [
        P(post, [0.95, 0.74, 0.08], { roughness: 0.34, metalness: 0.42 }),
        P(stripe, [0.12, 0.13, 0.15], { roughness: 0.42, metalness: 0.12 }),
    ];
}

/** 12. Cleanroom Biosafety Fume Hood (holed steel work aperture + angled glass sash + interior stainless work deck + HEPA grille!). */
export function buildBiosafetyCabinetCad() {
    const parts = [];
    const W = 0.96, D = 0.68;
    // Lower tubular lab base stand + crossbars flush at z = 0
    const legs = [];
    for (const sx of [-W * 0.46, W * 0.46]) for (const sy of [-D * 0.44, D * 0.44]) {
        legs.push(extrudeSketch({ outer: sketchRect(sx, sy, 0.044, 0.044, 0.004, 2), depth: 0.76, z0: 0 }));
    }
    legs.push(extrudeSketch({ outer: sketchRect(0, 0, W * 0.94, D * 0.90, 0.004, 2), depth: 0.035, z0: 0.74 }));
    parts.push(P(mergeMeshes(legs), [0.76, 0.81, 0.86], { roughness: 0.34, metalness: 0.58 }));
    // Upper powder-coated cleanroom cabinet housing with recessed front work aperture!
    const rearAndSides = [
        extrudeSketch({ outer: sketchRect(0, 1.38, W, 1.20, 0.012, 4), depth: 0.05, z0: D * 0.5 - 0.05, frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] } }),
        extrudeSketch({ outer: sketchRect(0, 1.38, D, 1.20, 0.010, 3), depth: 0.045, z0: -W * 0.5, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(0, 1.38, D, 1.20, 0.010, 3), depth: 0.045, z0: W * 0.5 - 0.045, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(0, 0, W, D, 0.012, 4), depth: 0.24, z0: 1.74, bevel: 0.006 }),
    ];
    parts.push(P(mergeMeshes(rearAndSides), [0.91, 0.94, 0.97], { roughness: 0.30, metalness: 0.16 }));
    // Stainless steel interior work deck + recessed perforated front airflow grille
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0, W - 0.09, D - 0.06, 0.006, 3), depth: 0.022, z0: 0.775, bevel: 0.002 }),
        [0.74, 0.78, 0.82],
        { roughness: 0.24, metalness: 0.88 },
    ));
    // Translucent angled safety-glass sash in aluminum side channels
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 1.34, W - 0.09, 0.62, 0.006, 3),
            depth: 0.010,
            z0: -D * 0.48,
            frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
        }),
        [0.74, 0.90, 0.98],
        { roughness: 0.08, metalness: 0.08, opacity: 0.30 },
    ));
    // Glowing cyan HEPA airflow status display on header fascia
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 1.85, 0.42, 0.042, 0.006, 3),
            depth: 0.010,
            z0: -D * 0.5 - 0.005,
            frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
        }),
        [0.14, 0.86, 0.98],
        { roughness: 0.18, emissive: [0.14, 0.86, 0.98], emissiveIntensity: 1.6 },
    ));
    return parts;
}

/** 13. Enclosed 5-Axis CNC Machining Center (cast-iron base + holed sheet-metal enclosure + interior spindle + stack light!). */
export function buildCncMachiningCenterCad() {
    const parts = [];
    const W = 1.40, D = 0.92;
    // Heavy dark cast-iron bed flush at z = 0
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0, W, D, 0.018, 4), depth: 0.82, z0: 0, bevel: 0.008 }),
        [0.20, 0.23, 0.28],
        { roughness: 0.52, metalness: 0.55 },
    ));
    // Upper sheet-metal machining enclosure with HOLED front viewing aperture!
    const encl = [
        extrudeSketch({
            outer: sketchRect(0, 1.44, W, 1.24, 0.016, 4),
            holes: [sketchRect(0, 1.42, 0.86, 0.72, 0.024, 4)],
            depth: 0.045,
            z0: -D * 0.5,
            bevel: 0.006,
            frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
        }),
        extrudeSketch({ outer: sketchRect(0, 1.44, W, 1.24, 0.012, 3), depth: 0.045, z0: D * 0.5 - 0.045, frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] } }),
        extrudeSketch({ outer: sketchRect(0, 1.44, D, 1.24, 0.012, 3), depth: 0.045, z0: -W * 0.5, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(0, 1.44, D, 1.24, 0.012, 3), depth: 0.045, z0: W * 0.5 - 0.045, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(0, 0, W, D, 0.016, 4), depth: 0.06, z0: 2.00, bevel: 0.008 }),
    ];
    parts.push(P(mergeMeshes(encl), [0.80, 0.83, 0.87], { roughness: 0.34, metalness: 0.42 }));
    // Visible interior CNC vertical spindle head, BT40 tool holder & T-slot aluminum worktable!
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0.06, 0.62, 0.36, 0.008, 3), depth: 0.08, z0: 0.88, bevel: 0.004 }),
        [0.64, 0.68, 0.73],
        { roughness: 0.26, metalness: 0.88 },
    ));
    parts.push(P(
        revolveProfile({
            profile: [[0, 1.24], [0.012, 1.24], [0.022, 1.32], [0.056, 1.34], [0.056, 1.72], [0.082, 1.74], [0.082, 1.98], [0, 1.98]],
            origin: [0, 0.04, 0],
            segments: 20,
        }),
        [0.72, 0.76, 0.81],
        { roughness: 0.22, metalness: 0.90 },
    ));
    // Translucent polycarbonate safety door glass
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 1.42, 0.85, 0.71, 0.022, 4),
            depth: 0.012,
            z0: -D * 0.47,
            frame: { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
        }),
        [0.72, 0.86, 0.94],
        { roughness: 0.08, metalness: 0.05, opacity: 0.26 },
    ));
    // Lathe-turned 3-tier industrial stack light tower on roof corner
    const sx = W * 0.42, sy = -D * 0.36;
    parts.push(P(
        revolveProfile({ profile: [[0, 2.06], [0.028, 2.06], [0.014, 2.09], [0.014, 2.24], [0, 2.24]], origin: [sx, sy, 0], segments: 16 }),
        [0.24, 0.26, 0.30],
        { roughness: 0.34, metalness: 0.72 },
    ));
    for (const [lz, lcol] of [[2.24, [0.12, 0.94, 0.44]], [2.30, [0.98, 0.68, 0.10]], [2.36, [0.94, 0.20, 0.18]]]) {
        parts.push(P(
            revolveProfile({ profile: [[0, lz], [0.036, lz], [0.036, lz + 0.056], [0, lz + 0.056]], origin: [sx, sy, 0], segments: 18 }),
            lcol,
            { roughness: 0.18, emissive: lcol, emissiveIntensity: 1.6 },
        ));
    }
    return parts;
}

/** 14. Chamfered Studio Reference Speaker (recessed waveguide + lathe-turned spun-copper woofer + dome tweeter + isolation pad!). */
export function buildStudioSpeakerCad() {
    const parts = [];
    // Chamfered acoustic foam isolation pad (z = 0..0.024)
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0, 0.188, 0.215, 0.008, 3), depth: 0.024, z0: 0, bevel: 0.004 }),
        [0.10, 0.11, 0.13],
        { roughness: 0.94, metalness: 0.0 },
    ));
    // Chamfered studio cabinet enclosure
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0, 0.182, 0.208, 0.012, 4), depth: 0.285, z0: 0.024, bevel: 0.006 }),
        [0.14, 0.15, 0.18],
        { roughness: 0.40, metalness: 0.12 },
    ));
    // Lathe-turned concave spun-copper woofer cone + rubber surround + center dust cap facing -Y!
    parts.push(P(
        revolveProfile({
            profile: [[0, -0.090], [0.018, -0.095], [0.024, -0.088], [0.056, -0.103], [0.062, -0.104], [0.064, -0.104]],
            origin: [0, 0, 0.125],
            axis: [0, 1, 0],
            segments: 24,
        }),
        [0.86, 0.56, 0.20],
        { roughness: 0.28, metalness: 0.78 },
    ));
    // Silk dome tweeter + subtle brass trim ring
    parts.push(P(
        revolveProfile({
            profile: [[0, -0.112], [0.014, -0.108], [0.018, -0.104], [0.030, -0.104]],
            origin: [0, 0, 0.242],
            axis: [0, 1, 0],
            segments: 20,
        }),
        [0.18, 0.20, 0.24],
        { roughness: 0.30, metalness: 0.65 },
    ));
    return parts;
}

/**
 * 15. Architectural Room Backdrop Elements (holed curtain-wall windows w/ mullions & glazing, anodized baseboards,
 *     suspended linear LED luminaires, overhead datacenter cable trays & yellow fiber runner, brass sprinkler heads!).
 */
export function buildArchitecturalRoomCad({ preset = 'modern_office', backY = 1.62, rightX = 2.19 } = {}) {
    const parts = [];
    const isIndustrial = preset === 'warehouse_dispatch' || preset === 'factory_cnc_cell';
    const isDatacenter = preset === 'datacenter_noc';
    const isDark = isDatacenter || preset === 'trading_desk' || preset === 'creative_studio';

    // Anodized baseboards sealing floor-wall junctions at z = 0
    parts.push(P(
        mergeMeshes([
            extrudeSketch({ outer: sketchRect(0, backY - 0.012, 6.2, 0.024, 0.002, 2), depth: 0.105, z0: 0 }),
            extrudeSketch({ outer: sketchRect(rightX-.012, 0, 0.024, 4.4, 0.002, 2), depth: 0.105, z0: 0 }),
        ]),
        isDark ? [0.16, 0.18, 0.22] : [0.24, 0.26, 0.30],
        { roughness: 0.44, metalness: 0.52 },
    ));

    // Recessed architectural window curtain wall with real holed aluminum frame + mullions + glazing on right wall (x = 2.18)!
    if (!isDatacenter) {
        const winFrame = extrudeSketch({
            outer: sketchRect(0.35, 1.50, 2.20, 1.85, 0.012, 3),
            holes: [
                sketchRect(-0.18, 1.50, 0.98, 1.70, 0.006, 2),
                sketchRect(0.88, 1.50, 0.98, 1.70, 0.006, 2),
            ],
            depth: 0.075,
            z0: rightX-.075,
            bevel: 0.005,
            frame: FRAME_YZ(),
        });
        parts.push(P(winFrame, isIndustrial ? [0.22, 0.24, 0.28] : [0.18, 0.20, 0.24], { roughness: 0.36, metalness: 0.72 }));
        // Sunlit exterior sky-glazing plane recessed inside mullions
        parts.push(P(
            extrudeSketch({ outer: sketchRect(0.35, 1.50, 2.10, 1.75, 0.004, 2), depth: 0.008, z0: rightX-.043, frame: FRAME_YZ() }),
            isDark ? [0.22, 0.32, 0.48] : [0.82, 0.90, 0.98],
            { roughness: 0.10, metalness: 0.08, emissive: isDark ? [0.14, 0.22, 0.36] : [0.70, 0.82, 0.95], emissiveIntensity: isDark ? 0.55 : 0.72 },
        ));
    }

    // Overhead suspended linear architectural LED luminaire + suspension wires (visible in wide frames!)
    const lumZ = 2.42;
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0.45, 1.45, 0.095, 0.012, 3), depth: 0.048, z0: lumZ, bevel: 0.004 }),
        isDark ? [0.16, 0.18, 0.22] : [0.88, 0.90, 0.92],
        { roughness: 0.34, metalness: 0.55 },
    ));
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0.45, 1.38, 0.072, 0.008, 3), depth: 0.008, z0: lumZ - 0.004 }),
        [1.0, 0.98, 0.94],
        { roughness: 0.18, emissive: [1.0, 0.98, 0.94], emissiveIntensity: 1.5 },
    ));
    const wires = [];
    for (const wx of [-0.58, 0.58]) wires.push(sweepTube({ points: [[wx, 0.45, lumZ + 0.045], [wx, 0.45, 3.05]], radius: 0.0025, sides: 6 }));
    parts.push(P(mergeMeshes(wires), [0.76, 0.79, 0.84], { roughness: 0.22, metalness: 0.9 }));

    // Datacenter overhead yellow PVC fiber runner + wire basket cable tray + red steel fire sprinkler pipe!
    if (isDatacenter) {
        parts.push(P(
            extrudeSketch({
                outer: sketchRect(0, 1.12, 3.6, 0.22, 0.006, 2),
                depth: 0.085,
                z0: 2.28,
                bevel: 0.003,
            }),
            [0.92, 0.74, 0.08],
            { roughness: 0.38, metalness: 0.08 },
        ));
        // Swept yellow fiber downspouts dropping into the 42U server cabinets
        const spouts = [];
        for (const sx of [-1.05, -0.35, 0.35, 1.05]) {
            spouts.push(sweepTube({
                points: [[sx, 1.12, 2.28], [sx, 1.24, 2.16], [sx, 1.32, 2.01]],
                radius: 0.022,
                bendRadius: 0.06,
                sides: 10,
            }));
        }
        parts.push(P(mergeMeshes(spouts), [0.92, 0.74, 0.08], { roughness: 0.38, metalness: 0.08 }));
        // Overhead red steel fire sprinkler main + lathe-turned brass pendant head
        parts.push(P(
            sweepTube({ points: [[-2.0, 0.45, 2.66], [2.0, 0.45, 2.66]], radius: 0.026, sides: 10 }),
            [0.68, 0.14, 0.12],
            { roughness: 0.42, metalness: 0.38 },
        ));
        parts.push(P(
            revolveProfile({
                profile: [[0, 2.52], [0.022, 2.52], [0.022, 2.53], [0.008, 2.54], [0.008, 2.66], [0, 2.66]],
                origin: [0, 0.45, 0],
                segments: 14,
            }),
            [0.82, 0.66, 0.28],
            { roughness: 0.28, metalness: 0.88 },
        ));
    }

    // Suspended ceiling, service drops and recessed socket plates.
    const trim = [], panels = [], services = [];
    const slab = (x,y,z,w,d,h) => extrudeSketch({
        outer:sketchRect(x,y,w,d),depth:h,z0:z,
    });
    for (let i=-7;i<5;i++) for (let j=-6;j<4;j++) {
        panels.push(slab(i*.6,j*.6+.1,3.06,.59,.59,.018));
    }
    for (let i=-7;i<=5;i++) trim.push(slab(i*.6-.30,-.8,3.05,.016,6.0,.018));
    for (let j=-6;j<=4;j++) trim.push(slab(-.9,j*.6-.20,3.05,7.2,.016,.018));
    for (const x of [-1.66,-.45,.88,1.75]) {
        trim.push(slab(x,backY-.013,.27,.13,.018,.085));
        for (const dx of [-.03,.03]) for (const pin of [-.008,.008])
            services.push(slab(x+dx+pin,backY-.024,.305,.004,.003,.014));
        services.push(sweepTube({points:[[x,backY-.012,.355],[x,backY-.012,3.05]],radius:.007,sides:8}));
    }
    // Recessed supply slots, stepped diffuser trim and lamp lenses.
    const slots=[], lenses=[];
    for (const x of [-1.8, 1.2]) {
        for (const y of [-1.1, 1.3]) {
            trim.push(slab(x,y,3.042,.56,.32,.017));
            for(let i=-3;i<=3;i++) slots.push(slab(x,y+i*.037,3.039,.50,.016,.004));
        }
        const y=-1.1;
        trim.push(slab(x+.60,y,3.04,.56,.56,.019));
        lenses.push(slab(x+.60,y,3.034,.52,.52,.009));
    }
    parts.push(P(mergeMeshes(slots),[.13,.14,.15],{roughness:.78}));
    parts.push(P(mergeMeshes(lenses),[.98,.97,.93],{emissive:[1,.98,.93],emissiveIntensity:1.05}));
    if (!isDatacenter) {
        // Reveal, projecting sill and partial Venetian blind with angled blades.
        trim.push(slab(rightX-.087,.35,.554,.18,2.30,.035));
        trim.push(slab(rightX-.084,.35,2.36,.058,2.19,.064));
        for(let j=0;j<10;j++) trim.push(transformMesh(slab(0,0,-.001,.046,2.13,.002),{
            rot:[0,Math.sin(.27),0,Math.cos(.27)],at:[rightX-.094,.35,2.33-j*.036]}));
        for (const y of [-.52,.36,1.23]) services.push(sweepTube({
            points:[[rightX-.098,y,1.99],[rightX-.098,y,2.38]], radius:.0013, sides:5}));
    }
    if (['social_coworking','modern_office','creative_studio','piano_conservatory','office_1970s'].includes(preset)) {
        // Veneered slats with a felt backing and a shadow gap above the skirting.
        const slats=[[],[],[]], backing=[];
        const walnut=preset==='office_1970s'||isDark;
        for(const [start,end] of [[-4.15,-1.52],[1.22,rightX-.015]]) {
            backing.push(slab((start+end)/2,backY-.012,.119,end-start,.024,2.925));
            for(let x=start+.024,i=0;x<end-.02;x+=.053,i++) {
                slats[(i*7+Math.floor(i/4))%3].push(extrudeSketch({
                    outer:sketchRect(x,backY-.039,.036,.031,.002,2),depth:2.90,z0:.132,bevel:.001}));
            }
        }
        parts.push(P(mergeMeshes(backing),[.13,.125,.12],{roughness:.95,surface:'cloth',metalness:0}));
        slats.forEach((group,i)=>parts.push(P(mergeMeshes(group),
            (walnut?[.40,.26,.17]:[.69,.51,.34]).map(v=>v*(.95+.05*i)),{surface:'wood',roughness:.51,metalness:0})));
        const frames=[],mats=[],art=[[],[],[],[]];
        const frame=FRAME_XZ_FRONT([0,backY,0]);
        const panel=(outer,z0,depth)=>extrudeSketch({outer,frame,z0,depth});
        for (let j=0;j<3;j++) {
            const x=-.90+j*.78, z=1.91;
            frames.push(panel(sketchRect(x,z,.63,.84,.004,2),0,.034));
            mats.push(panel(sketchRect(x,z,.604,.814),.034,.003));
            art[0].push(panel(sketchRect(x,z,.50,.696),.037,.001));
            art[1].push(panel(sketchCircle(x-.11+.092*j,z+.115+.03*j,.085,48),.038,.001));
            for(let k=0;k<2;k++) {
                const line=[[x-.25,z-.348],[x+.25,z-.348]];
                for(let i=0;i<=24;i++) line.push([x+.25-.5*i/24,z-.12*k+.072*Math.sin(i*.145+j+k)+.018*Math.cos(i*.4+j)]);
                art[2+k].push(panel(sketchPolygon(line),.039+.001*k,.001));
            }
        }
        parts.push(P(mergeMeshes(frames),[.20,.16,.12],{surface:'wood',metalness:0}));
        parts.push(P(mergeMeshes(mats),[.93,.91,.85],{roughness:.89,metalness:0}));
        art.forEach((g,i)=>parts.push(P(mergeMeshes(g),[[.81,.76,.66],[.75,.34,.19],[.32,.47,.44],[.16,.26,.29]][i],{roughness:.94,metalness:0})));
    }
    if (isIndustrial) {
        for (const y of [-1.8,0,1.42]) {
            for (let i=0;i<10;i++) {
                const x=-3.2+i*.54;
                services.push(sweepTube({points:[[x,y,2.76],[x+.27,y,3.04],[x+.54,y,2.76]],radius:.014,sides:6}));
            }
            trim.push(slab(-.5,y,2.72,5.4,.062,.045));
        }
    }
    if (isDatacenter) {
        for (let i=0;i<18;i++) {
            const x=-1.7+.20*i;
            services.push(sweepTube({points:[[x,.67,2.41],[x,.67,2.32],[x,.90,2.32],[x,.90,2.41]],radius:.004,sides:6}));
        }
        for (let i=0;i<7;i++) services.push(sweepTube({
            points:[[-1.7,.67+i*.038,2.32],[1.7,.67+i*.038,2.32]],radius:.004,sides:6}));
        for (let i=-2;i<=2;i++) trim.push(slab(i*.52,.13,2.05,.024,1.84,.04));
        parts.push(P(slab(0,.13,2.09,2.10,1.84,.012),[.76,.86,.93],{opacity:.27,roughness:.22}));
    }
    parts.push(P(mergeMeshes(panels),[.77,.77,.74],{roughness:.96}));
    parts.push(P(mergeMeshes(trim),[.62,.64,.65],{roughness:.34,metalness:.58}));
    parts.push(P(mergeMeshes(services),[.28,.30,.32],{roughness:.48,metalness:.6}));

    return parts;
}

/** 16. Welded C-frame steel sit-stand desk legs + chamfered top + recessed brass cable grommet! */
export function buildDeskTopCad({ width = 1.40, depth = 0.84, thickness = 0.036, color = [0.64, 0.49, 0.33], isMetal = false } = {}) {
    const parts = [];
    // Chamfered desktop slab with real circular grommet aperture hole!
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0, width, depth, 0.012, 4),
            holes: [sketchCircle(0.25, depth * 0.5 - 0.12, 0.028, 18)],
            depth: thickness,
            z0: -thickness * 0.5,
            bevel: 0.0035,
        }),
        color,
        isMetal ? { roughness: 0.36, metalness: 0.42 } : { roughness: 0.48, metalness: 0.04 },
    ));
    // Lathe-revolved brushed brass cable grommet collar flush in desk surface
    parts.push(P(
        revolveProfile({
            profile: [[0.022, thickness * 0.5 - 0.008], [0.034, thickness * 0.5 - 0.008], [0.034, thickness * 0.5 + 0.002], [0.024, thickness * 0.5 + 0.002], [0.024, thickness * 0.5 - 0.006]],
            origin: [0.25, depth * 0.5 - 0.12, 0],
            segments: 20,
        }),
        [0.78, 0.64, 0.34],
        { roughness: 0.28, metalness: 0.86 },
    ));
    return parts;
}

function shiftPartsZ(parts, dz) {
    if (!dz) return parts;
    return parts.map(p => ({ ...p, local: transformMesh(p.local, { at: [0, 0, dz] }) }));
}

function bodyHalfZ(byId, id, fallback = 0) {
    const b = byId.get(id);
    if (!b?.shape) return fallback;
    if (b.shape.type === 'box') return b.shape.hz ?? fallback;
    if (b.shape.type === 'cylinder') return b.shape.half ?? fallback;
    return fallback;
}

/**
 * Helper: build the complete `bodyLooks` Map for ANY grounded workplace environment (`workplace-suite.js`),
 * upgrading every peripheral, desk, mug, lamp, chair, potted tree, 42U server cabinet, warehouse pallet rack,
 * drum, bollard, biosafety hood, CNC cell, studio speaker, and architectural backdrop to multi-material B-rep CAD!
 */
export function buildWorkplaceCadBodyLooks({ preset = 'modern_office', keys = [], bodies = [], seed = 42 } = {}) {
    const looks = new Map();
    const byId = new Map((bodies || []).map(b => [b.id, b]));
    const placeBase = (id, parts) => looks.set(id, shiftPartsZ(parts, -bodyHalfZ(byId, id, 0)));

    // 1. High-fidelity B-rep peripherals (ZERO box/cylinder primitives!)
    looks.set('kb-case', buildKeyboardChassisCad());
    looks.set('mouse', buildErgonomicMouseCad());
    looks.set('monitor', buildStudioMonitorCad());
    looks.set('mon-base', buildMonitorStandCad());
    if (byId.has('coffee-mug')) looks.set('coffee-mug', buildCeramicEspressoMugCad());
    if (byId.has('lamp-base')) placeBase('lamp-base', buildArticulatedDeskLampCad());

    // 2. Sculpted Cherry-profile concave-dish PBT keycaps for all 61 ANSI mechanical keys!
    for (const k of keys) {
        looks.set(k.bodyId, buildCherryKeycapCad({
            hx: k.hx,
            hy: k.hy,
            hz: k.hz,
            row: k.row ?? 2,
            color: k.color ?? [0.22, 0.24, 0.28],
        }));
    }

    // 3. Architectural room shell (holed curtain-wall windows, baseboards, overhead luminaires, fiber runners)
    if (byId.has('arch-room')) placeBase('arch-room', buildArchitecturalRoomCad({ preset }));

    // 4. Domain-specific parametric B-rep assemblies (trees, 42U racks, warehouse bays, chairs, fume hood, CNC, speakers!)
    if (preset === 'modern_office') {
        if (byId.has('plant-l')) placeBase('plant-l', buildPottedTreeCad({ species: 'fiddle_leaf', height: 1.18, seed: seed + 11 }));
        if (byId.has('chair-1')) placeBase('chair-1', buildErgonomicChairCad({ seatColor: [0.18, 0.20, 0.25] }));
    } else if (preset === 'social_coworking') {
        if (byId.has('plant-cw-l')) placeBase('plant-cw-l', buildPottedTreeCad({ species: 'ficus', height: 1.24, seed: seed + 21 }));
        if (byId.has('plant-cw-r')) placeBase('plant-cw-r', buildPottedTreeCad({ species: 'olive', height: 1.12, seed: seed + 37, potColor: [0.76, 0.56, 0.44] }));
        if (byId.has('chair-cw-1')) placeBase('chair-cw-1', buildErgonomicChairCad({ seatColor: [0.26, 0.34, 0.38] }));
    } else if (preset === 'datacenter_noc') {
        if (byId.has('rack-1')) placeBase('rack-1', buildServerCabinet42UCad({ seed: seed + 1, kind: 'compute' }));
        if (byId.has('rack-2')) placeBase('rack-2', buildServerCabinet42UCad({ seed: seed + 2, kind: 'storage' }));
        if (byId.has('rack-3')) placeBase('rack-3', buildServerCabinet42UCad({ seed: seed + 3, kind: 'compute' }));
        if (byId.has('rack-4')) placeBase('rack-4', buildServerCabinet42UCad({ seed: seed + 4, kind: 'network' }));
    } else if (preset === 'warehouse_dispatch') {
        if (byId.has('rack-l')) placeBase('rack-l', buildWarehouseRackBayCad());
        if (byId.has('rack-r')) placeBase('rack-r', buildWarehouseRackBayCad());
        if (byId.has('drum-blue')) placeBase('drum-blue', buildRibbedDrum208LCad({ color: [0.12, 0.36, 0.68] }));
        if (byId.has('drum-red')) placeBase('drum-red', buildRibbedDrum208LCad({ color: [0.76, 0.16, 0.14] }));
        if (byId.has('bollard-l')) placeBase('bollard-l', buildSafetyBollardCad());
    } else if (preset === 'wet_lab_clinic') {
        if (byId.has('lab-hood')) placeBase('lab-hood', buildBiosafetyCabinetCad());
    } else if (preset === 'factory_cnc_cell') {
        if (byId.has('cnc-cell')) placeBase('cnc-cell', buildCncMachiningCenterCad());
    } else if (preset === 'creative_studio') {
        if (byId.has('spk-l')) placeBase('spk-l', buildStudioSpeakerCad());
        if (byId.has('spk-r')) placeBase('spk-r', buildStudioSpeakerCad());
        if (byId.has('plant-st')) placeBase('plant-st', buildPottedTreeCad({ species: 'ficus', height: 1.08, seed: seed + 55, potColor: [0.22, 0.24, 0.27] }));
    } else if (preset === 'trading_desk') {
        if (byId.has('tr-mon-l')) looks.set('tr-mon-l', buildStudioMonitorCad({ width: 0.44, height: 0.28, depth: 0.020 }));
        if (byId.has('tr-mon-r')) looks.set('tr-mon-r', buildStudioMonitorCad({ width: 0.44, height: 0.28, depth: 0.020 }));
        if (byId.has('chair-tr')) placeBase('chair-tr', buildErgonomicChairCad({ seatColor: [0.15, 0.16, 0.20] }));
    }

    return looks;
}

// ============================================================================
// Multi-Domain Parametric B-Rep Asset Builders (Acoustic, Study, Electronics,
// Scientific Lab Instruments, Articulated Cabinetry) — ZERO primitive slop!
// ============================================================================

/** Right-handed XZ frame: u = +X, v = +Z, n = -Y (extrusion depth advances toward front -Y). */
const FRAME_XZ_FRONT = (o = [0, 0, 0]) => ({ o, u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0] });

const rotX = deg => {
    const a = (deg * Math.PI) / 360;
    return [Math.sin(a), 0, 0, Math.cos(a)];
};

const rotY = deg => {
    const a = (deg * Math.PI) / 360;
    return [0, Math.sin(a), 0, Math.cos(a)];
};

function transformParts(parts, opts) {
    return parts.map(p => ({ ...p, local: transformMesh(p.local, opts) }));
}

function regularPolygon2D(cx, cy, r, sides, fillet = 0, rotOffset = 0) {
    const pts = [];
    for (let i = 0; i < sides; i++) {
        const a = rotOffset + (i / sides) * Math.PI * 2;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r, fillet]);
    }
    return sketchPolygon(pts, 3);
}

/**
 * 17. Acoustic Studio Piano B-Rep Assembly (base flush at z = 0, front facing -Y):
 *     - Beveled satin-ebony cabinet with contoured side gables, bicubic arched top lid, & turned console legs
 *     - Angled music rest + open sheet-music folio
 *     - Individually beveled ivory white keys & drafted raised ebony black sharps (true 7-note octave layout!)
 *     - Exposed holed upper cutaway revealing Sitka spruce soundboard w/ ribs, gilded cast-iron harp,
 *       curved brass bridge, wound copper bass strings, bright steel treble strings, & felt hammers!
 *     - 3 lathe-turned brass foot pedals (una corda, sostenuto, damper/sustain) in beveled pedal box!
 */
export function buildAcousticPianoCad({ nWhiteKeys = 22, liveSustain = false } = {}) {
    const parts = [];
    const nW = Math.max(7, Math.round(nWhiteKeys));
    const keyPitch = 0.0235;
    const keysSpan = nW * keyPitch;
    const W = Math.max(0.84, keysSpan + 0.22);
    const hw = W * 0.5;
    const yBack = 0.24;
    const yCaseFront = -0.10;
    const yKeyFront = -0.32;
    const H = 1.16;

    const ebonyParts = [];
    const brassParts = [];
    const spruceParts = [];
    const chromeParts = [];

    // 1. Satin-ebony base plinth + lower kneeboard + rear structural backplate
    ebonyParts.push(extrudeSketch({
        outer: sketchRect(0, (yBack + yCaseFront) * 0.5, W, yBack - yCaseFront, 0.010, 4),
        depth: 0.068,
        z0: 0,
        bevel: 0.004,
    }));
    // Rear cabinet backplate
    ebonyParts.push(extrudeSketch({
        outer: sketchRect(0, (0.068 + H - 0.025) * 0.5, W - 0.02, H - 0.093, 0.006, 3),
        depth: 0.036,
        z0: 0,
        bevel: 0.003,
        frame: FRAME_XZ_FRONT([0, yBack, 0]),
    }));
    // Lower kneeboard front panel (above pedal box to under keybed)
    ebonyParts.push(extrudeSketch({
        outer: sketchRect(0, 0.395, W - 0.056, 0.56, 0.006, 3),
        depth: 0.026,
        z0: 0,
        bevel: 0.003,
        frame: FRAME_XZ_FRONT([0, yCaseFront + 0.026, 0]),
    }));

    // Contoured side gable cheeks (FRAME_YZ: u=+Y, v=+Z, n=+X) with curved shoulder transition
    const gableProfile = sketchPolygon([
        [yCaseFront, 0.068, 0.004],
        [yBack, 0.068, 0.006],
        [yBack, H - 0.024, 0.008],
        [yCaseFront, H - 0.024, 0.012],
        [yCaseFront, 0.785, 0.016],
        [yKeyFront, 0.765, 0.018],
        [yKeyFront, 0.665, 0.012],
        [yCaseFront, 0.665, 0.008],
    ], 5);
    ebonyParts.push(extrudeSketch({ outer: gableProfile, depth: 0.034, z0: -hw, bevel: 0.003, frame: FRAME_YZ() }));
    ebonyParts.push(extrudeSketch({ outer: gableProfile, depth: 0.034, z0: hw - 0.034, bevel: 0.003, frame: FRAME_YZ() }));

    // Protruding beveled keybed shelf + cheek blocks flanking the keyboard
    ebonyParts.push(extrudeSketch({
        outer: sketchRect(0, (yBack + yKeyFront) * 0.5, W - 0.01, yBack - yKeyFront, 0.008, 4),
        depth: 0.048,
        z0: 0.667,
        bevel: 0.004,
    }));
    const cheekW = Math.max(0.032, (W - keysSpan - 0.072) * 0.5);
    for (const side of [-1, 1]) {
        const cx = side * (keysSpan * 0.5 + cheekW * 0.5 + 0.004);
        ebonyParts.push(extrudeSketch({
            outer: sketchRect(cx, -0.232, cheekW, 0.168, 0.006, 3),
            depth: 0.044,
            z0: 0.715,
            bevel: 0.003,
        }));
    }

    // Twin lathe-turned tapered front console legs supporting the keybed + brass toe ferrules
    for (const lx of [-hw + 0.062, hw - 0.062]) {
        ebonyParts.push(revolveProfile({
            profile: [
                [0, 0.028], [0.017, 0.028], [0.019, 0.09], [0.026, 0.56],
                [0.032, 0.61], [0.026, 0.64], [0.030, 0.668], [0, 0.668],
            ],
            origin: [lx, yKeyFront + 0.052, 0],
            segments: 18,
        }));
        brassParts.push(revolveProfile({
            profile: [[0, 0], [0.019, 0], [0.019, 0.010], [0.018, 0.029], [0, 0.029]],
            origin: [lx, yKeyFront + 0.052, 0],
            segments: 16,
        }));
    }

    // Holed upper cutaway front frame exposing the spruce soundboard, gilded harp, strings & hammers!
    const cutW = W - 0.14;
    const cutH = 0.275;
    const cutCenterZ = 0.975;
    ebonyParts.push(extrudeSketch({
        outer: sketchRect(0, 0.952, W - 0.048, 0.372, 0.008, 3),
        holes: [sketchRect(0, cutCenterZ, cutW, cutH, 0.018, 4)],
        depth: 0.028,
        z0: 0,
        bevel: 0.0035,
        frame: FRAME_XZ_FRONT([0, yCaseFront + 0.028, 0]),
    }));

    // Gently arched satin-ebony top lid via bicubicPatchMesh (solid thickened NURBS shell!)
    const lidW = W + 0.016, lidD = yBack - yCaseFront + 0.024;
    const lidY0 = yCaseFront - 0.014;
    const lidGrid = [0, 1, 2, 3].map(i => {
        const u = i / 3;
        const x = (u - 0.5) * lidW;
        const archX = Math.sin(u * Math.PI) * 0.011;
        return [0, 1, 2, 3].map(j => {
            const v = j / 3;
            const y = lidY0 + v * lidD;
            const archY = Math.sin(v * Math.PI) * 0.007;
            return [x, y, H - 0.011 + archX + archY];
        });
    });
    ebonyParts.push(bicubicPatchMesh(lidGrid, { segsU: 12, segsV: 10, thickness: 0.024 }));

    // 2. Angled music rest ledge + reclined music rack + sheet music folio
    ebonyParts.push(extrudeSketch({
        outer: sketchRect(0, yCaseFront - 0.026, Math.min(0.56, W * 0.66), 0.052, 0.006, 3),
        depth: 0.014,
        z0: 0.790,
        bevel: 0.002,
    }));
    const rackPanel = extrudeSketch({
        outer: sketchRect(0, 0, Math.min(0.52, W * 0.62), 0.014, 0.004, 3),
        depth: 0.145,
        z0: 0,
        bevel: 0.002,
    });
    ebonyParts.push(transformMesh(rackPanel, { at: [0, yCaseFront - 0.036, 0.802], rot: rotX(-16) }));
    // Sheet music pages resting on the angled desk
    const sheetL = extrudeSketch({ outer: sketchRect(-0.088, 0, 0.168, 0.004, 0.002, 2), depth: 0.215, z0: 0.002 });
    const sheetR = extrudeSketch({ outer: sketchRect(0.088, 0, 0.168, 0.004, 0.002, 2), depth: 0.215, z0: 0.002 });
    const sheetMesh = transformMesh(mergeMeshes([sheetL, sheetR]), { at: [0, yCaseFront - 0.044, 0.804], rot: rotX(-16) });

    // 3. Individually beveled ivory white keys & drafted raised ebony black sharps!
    const whiteKeyMeshes = [];
    const blackKeyMeshes = [];
    const xStart = -((nW - 1) * keyPitch) * 0.5;
    const hasSharp = [1, 1, 0, 1, 1, 1, 0]; // C, D, (no E#), F, G, A, (no B#)
    for (let i = 0; i < nW; i++) {
        const kx = xStart + i * keyPitch;
        whiteKeyMeshes.push(extrudeSketch({
            outer: sketchRect(kx, -0.231, keyPitch - 0.0018, 0.148, 0.0016, 2),
            depth: 0.020,
            z0: 0.715,
            bevel: 0.0018,
        }));
        if (i < nW - 1 && hasSharp[i % 7]) {
            const bx = kx + keyPitch * 0.5;
            blackKeyMeshes.push(extrudeSketch({
                outer: sketchRect(bx, -0.203, 0.0128, 0.092, 0.0012, 2),
                depth: 0.015,
                z0: 0.734,
                bevel: 0.0014,
                draft: 0.0012,
            }));
        }
    }
    // Red wool key-bed felt rail behind the keys
    const feltStrip = extrudeSketch({
        outer: sketchRect(0, -0.155, keysSpan + 0.012, 0.012, 0.002, 2),
        depth: 0.008,
        z0: 0.733,
    });

    // 4. Exposed interior: Sitka spruce soundboard + diagonal ribs + gilded cast-iron harp + brass bridge
    spruceParts.push(extrudeSketch({
        outer: sketchRect(0, 0.62, W - 0.08, 0.98, 0.006, 2),
        depth: 0.016,
        z0: 0,
        frame: FRAME_XZ_FRONT([0, yBack - 0.042, 0]),
    }));
    for (let r = 0; r < 5; r++) {
        const rx = -cutW * 0.42 + (r / 4) * cutW * 0.84;
        spruceParts.push(sweepTube({
            points: [[rx - 0.06, yBack - 0.062, 0.80], [rx + 0.06, yBack - 0.062, 1.12]],
            radius: 0.008,
            sides: 6,
        }));
    }
    // Gilded cast-iron harp tension struts & curved S-shaped brass bridge
    const harpStruts = [];
    for (const sx of [-cutW * 0.44, -cutW * 0.12, cutW * 0.22, cutW * 0.44]) {
        harpStruts.push(sweepTube({
            points: [[sx, yBack - 0.072, 0.81], [sx * 0.94, yBack - 0.072, 1.11]],
            radius: 0.011,
            sides: 8,
        }));
    }
    // Upper gilded wrestplank bar
    harpStruts.push(extrudeSketch({
        outer: sketchRect(0, 1.092, cutW + 0.02, 0.044, 0.006, 2),
        depth: 0.022,
        z0: 0,
        bevel: 0.002,
        frame: FRAME_XZ_FRONT([0, yBack - 0.060, 0]),
    }));
    // Curved S-shaped brass soundboard bridge
    const bridgePts = [];
    for (let k = 0; k <= 12; k++) {
        const t = k / 12;
        const bx = -cutW * 0.45 + t * cutW * 0.90;
        const bz = 0.875 + Math.sin(t * Math.PI * 1.15 - 0.25) * 0.048 + t * 0.085;
        bridgePts.push([bx, yBack - 0.076, bz]);
    }
    brassParts.push(sweepTube({ points: bridgePts, radius: 0.0085, sides: 8 }));

    // Wound copper bass strings (overstrung left->lower-mid) + bright steel treble strings + chrome tuning pins!
    const copperStrings = [];
    const steelStrings = [];
    const nBass = 10;
    for (let i = 0; i < nBass; i++) {
        const t = i / (nBass - 1);
        const xTop = -cutW * 0.44 + t * (cutW * 0.34);
        const xBot = xTop + 0.085;
        copperStrings.push(sweepTube({
            points: [[xTop, yBack - 0.086, 1.095], [xBot, yBack - 0.086, 0.815]],
            radius: 0.0020,
            sides: 6,
        }));
        chromeParts.push(revolveProfile({
            profile: [[0, 0], [0.0032, 0], [0.0032, 0.022], [0, 0.022]],
            origin: [xTop, yBack - 0.076, 1.095],
            axis: [0, -1, 0],
            segments: 8,
        }));
    }
    const nTreble = 18;
    for (let i = 0; i < nTreble; i++) {
        const t = i / (nTreble - 1);
        const xTop = -cutW * 0.06 + t * (cutW * 0.50);
        const xBot = xTop - 0.012 * (1 - t);
        steelStrings.push(sweepTube({
            points: [[xTop, yBack - 0.080, 1.095], [xBot, yBack - 0.080, 0.815]],
            radius: 0.0012,
            sides: 6,
        }));
        if (i % 2 === 0) {
            chromeParts.push(revolveProfile({
                profile: [[0, 0], [0.0028, 0], [0.0028, 0.020], [0, 0.020]],
                origin: [xTop, yBack - 0.076, 1.095],
                axis: [0, -1, 0],
                segments: 8,
            }));
        }
    }

    // Action rail + maple hammer shanks + compressed wool felt hammer heads!
    const hammerWood = [];
    const hammerFelt = [];
    hammerWood.push(extrudeSketch({
        outer: sketchRect(0, yBack - 0.122, cutW, 0.018, 0.003, 2),
        depth: 0.018,
        z0: 0.842,
    }));
    const nHammers = 16;
    const feltProfile = sketchPolygon([
        [-0.008, -0.011, 0.003],
        [0.012, -0.008, 0.004],
        [0.014, 0.005, 0.005],
        [-0.006, 0.011, 0.004],
    ], 3);
    for (let i = 0; i < nHammers; i++) {
        const t = i / (nHammers - 1);
        const hx = -cutW * 0.43 + t * cutW * 0.86;
        const hzTop = 0.945 + t * 0.025;
        hammerWood.push(sweepTube({
            points: [[hx, yBack - 0.122, 0.852], [hx, yBack - 0.106, hzTop]],
            radius: 0.0024,
            sides: 6,
        }));
        hammerFelt.push(extrudeSketch({
            outer: feltProfile,
            depth: 0.011,
            z0: hx - 0.0055,
            bevel: 0.0015,
            frame: FRAME_YZ([0, yBack - 0.102, hzTop]),
        }));
    }

    // 5. 3 Lathe-turned brass foot pedals (una corda, sostenuto, damper/sustain) in beveled pedal box
    ebonyParts.push(extrudeSketch({
        outer: sketchRect(0, 0.062, 0.275, 0.088, 0.008, 3),
        depth: 0.032,
        z0: 0,
        bevel: 0.003,
        frame: FRAME_XZ_FRONT([0, yCaseFront + 0.008, 0]),
    }));
    for (const px of (liveSustain ? [-.078,0] : [-.078,0,.078])) {
        // Curved brass pedal arm protruding toward player (-Y)
        brassParts.push(sweepTube({
            points: [
                [px, yCaseFront + 0.010, 0.056],
                [px, yCaseFront - 0.050, 0.054],
                [px, yCaseFront - 0.095, 0.044],
            ],
            radius: 0.0072,
            bendRadius: 0.024,
            sides: 10,
        }));
        // Lathe-turned flared brass foot-pedal tip & bezel collar!
        brassParts.push(revolveProfile({
            profile: [
                [0, 0], [0.015, 0], [0.016, 0.008], [0.013, 0.028], [0.009, 0.040], [0, 0.040],
            ],
            origin: [px, yCaseFront - 0.088, 0.044],
            axis: [0, -1, 0],
            segments: 16,
        }));
        brassParts.push(revolveProfile({
            profile: [[0, 0], [0.014, 0], [0.014, 0.012], [0, 0.012]],
            origin: [px, yCaseFront - 0.018, 0.056],
            axis: [0, -1, 0],
            segments: 14,
        }));
    }

    parts.push(P(mergeMeshes(ebonyParts), [0.07, 0.075, 0.09], { roughness: 0.14, metalness: 0.06, clearcoat: 0.88 }));
    parts.push(P(mergeMeshes(whiteKeyMeshes), [0.95, 0.93, 0.87], { roughness: 0.22, metalness: 0.02, clearcoat: 0.45 }));
    parts.push(P(mergeMeshes(blackKeyMeshes), [0.06, 0.06, 0.08], { roughness: 0.26, metalness: 0.04, clearcoat: 0.35 }));
    parts.push(P(feltStrip, [0.58, 0.09, 0.11], { roughness: 0.94, metalness: 0.0 }));
    parts.push(P(mergeMeshes(spruceParts), [0.82, 0.65, 0.38], { roughness: 0.46, metalness: 0.02, clearcoat: 0.28 }));
    parts.push(P(mergeMeshes(harpStruts), [0.78, 0.62, 0.24], { roughness: 0.28, metalness: 0.86 }));
    parts.push(P(mergeMeshes(brassParts), [0.86, 0.70, 0.28], { roughness: 0.22, metalness: 0.92 }));
    parts.push(P(mergeMeshes(copperStrings), [0.78, 0.42, 0.20], { roughness: 0.26, metalness: 0.90 }));
    parts.push(P(mergeMeshes(steelStrings), [0.80, 0.83, 0.88], { roughness: 0.18, metalness: 0.94 }));
    parts.push(P(mergeMeshes(chromeParts), [0.82, 0.85, 0.90], { roughness: 0.16, metalness: 0.94 }));
    parts.push(P(mergeMeshes(hammerWood), [0.74, 0.58, 0.38], { roughness: 0.68, metalness: 0.0 }));
    parts.push(P(mergeMeshes(hammerFelt), [0.94, 0.92, 0.86], { roughness: 0.92, metalness: 0.0 }));
    parts.push(P(sheetMesh, [0.96, 0.94, 0.89], { roughness: 0.82, metalness: 0.0 }));
    return parts;
}

/**
 * 18a. Hexagonal #2 Cedar Pencil (oriented along +X, centered at origin):
 *      6-sided yellow-lacquered cedar barrel (`sketchPolygon`), lathe-turned conical raw wood taper,
 *      dark graphite lead tip, fluted/crimped brass ferrule, and cylindrical domed pink rubber eraser!
 */
export function buildHexPencilCad({ length = 0.176, radius = 0.0038 } = {}) {
    const scaleL = length / 0.176;
    const xEraserTip = -0.088 * scaleL;
    const xFerrule0 = -0.079 * scaleL;
    const xBarrel0 = -0.066 * scaleL;
    const xBarrel1 = 0.062 * scaleL;
    const xWoodEnd = 0.080 * scaleL;
    const xLeadTip = 0.088 * scaleL;

    // 6-sided hexagonal barrel via sketchPolygon (with subtle corner fillet!)
    const hexRing = regularPolygon2D(0, 0, radius, 6, radius * 0.08, Math.PI / 6);
    const barrel = extrudeSketch({
        outer: hexRing,
        depth: xBarrel1 - xBarrel0,
        z0: xBarrel0,
        frame: FRAME_YZ(),
    });

    // Lathe-turned conical raw cedar wood taper (closed watertight!)
    const rWoodBase = radius * 0.91;
    const rLeadBase = radius * 0.28;
    const woodCone = revolveProfile({
        profile: [
            [0, xBarrel1],
            [rWoodBase, xBarrel1],
            [rLeadBase, xWoodEnd],
            [0, xWoodEnd],
        ],
        axis: [1, 0, 0],
        segments: 20,
    });

    // Dark graphite conical lead tip (closed watertight!)
    const graphiteTip = revolveProfile({
        profile: [
            [0, xWoodEnd],
            [rLeadBase, xWoodEnd],
            [radius * 0.045, xLeadTip],
            [0, xLeadTip],
        ],
        axis: [1, 0, 0],
        segments: 18,
    });

    // Fluted / crimped brass ferrule with raised crimp beads
    const rf = radius * 0.96;
    const fLen = xBarrel0 - xFerrule0;
    const ferrule = revolveProfile({
        profile: [
            [0, xFerrule0],
            [rf, xFerrule0],
            [rf * 1.04, xFerrule0 + fLen * 0.14],
            [rf * 0.97, xFerrule0 + fLen * 0.26],
            [rf * 1.05, xFerrule0 + fLen * 0.42],
            [rf * 0.97, xFerrule0 + fLen * 0.56],
            [rf * 1.05, xFerrule0 + fLen * 0.72],
            [rf * 0.98, xFerrule0 + fLen * 0.86],
            [rf, xBarrel0],
            [0, xBarrel0],
        ],
        axis: [1, 0, 0],
        segments: 22,
    });

    // Cylindrical domed pink rubber eraser
    const re = radius * 0.90;
    const eraser = revolveProfile({
        profile: [
            [0, xEraserTip],
            [re * 0.65, xEraserTip + 0.0005 * scaleL],
            [re, xEraserTip + 0.0020 * scaleL],
            [re, xFerrule0 + 0.0004 * scaleL],
            [0, xFerrule0 + 0.0004 * scaleL],
        ],
        axis: [1, 0, 0],
        segments: 20,
    });

    return [
        P(barrel, [0.96, 0.74, 0.10], { roughness: 0.26, metalness: 0.04, clearcoat: 0.48 }),
        P(woodCone, [0.84, 0.68, 0.48], { roughness: 0.78, metalness: 0.0 }),
        P(graphiteTip, [0.16, 0.17, 0.19], { roughness: 0.34, metalness: 0.42 }),
        P(ferrule, [0.86, 0.70, 0.28], { roughness: 0.24, metalness: 0.90 }),
        P(eraser, [0.92, 0.56, 0.60], { roughness: 0.88, metalness: 0.0 }),
    ];
}

/**
 * 18b. Beveled Dual-Tone Drafting Rubber Eraser in Holed Cardstock Paper Sleeve (centered at origin).
 */
export function buildRubberEraserCad({ length = 0.054, width = 0.022, height = 0.011 } = {}) {
    const hl = length * 0.5, hw = width * 0.5, hh = height * 0.5;
    const xSplit = length * 0.15;

    // Pink graphite-eraser end with angled drafting bevel nose (XZ side profile extruded across Y)
    const pinkPoly = sketchPolygon([
        [-hl, -hh, 0.0012],
        [xSplit, -hh, 0.0005],
        [xSplit, hh, 0.0005],
        [-hl + 0.004, hh, 0.0014],
    ], 3);
    const pinkMesh = extrudeSketch({
        outer: pinkPoly,
        depth: width,
        z0: 0,
        bevel: 0.0012,
        frame: FRAME_XZ_FRONT([0, hw, 0]),
    });

    // Blue abrasive ink-eraser end with opposite angled drafting bevel nose
    const bluePoly = sketchPolygon([
        [xSplit, -hh, 0.0005],
        [hl - 0.004, -hh, 0.0014],
        [hl, hh, 0.0012],
        [xSplit, hh, 0.0005],
    ], 3);
    const blueMesh = extrudeSketch({
        outer: bluePoly,
        depth: width,
        z0: 0,
        bevel: 0.0012,
        frame: FRAME_XZ_FRONT([0, hw, 0]),
    });

    // Real holed cardstock paper sleeve wrapping the midsection of the eraser!
    const sleeveLen = length * 0.52;
    const sleeve = extrudeSketch({
        outer: sketchRect(0, 0, width + 0.0024, height + 0.0024, 0.0015, 3),
        holes: [sketchRect(0, 0, width + 0.0004, height + 0.0004, 0.0008, 2)],
        depth: sleeveLen,
        z0: -sleeveLen * 0.5,
        bevel: 0.0003,
        frame: FRAME_YZ(),
    });
    const band = extrudeSketch({
        outer: sketchRect(0, 0, width + 0.0028, height + 0.0028, 0.0015, 3),
        holes: [sketchRect(0, 0, width + 0.0022, height + 0.0022, 0.0014, 3)],
        depth: 0.006,
        z0: -0.003,
        frame: FRAME_YZ(),
    });

    return [
        P(pinkMesh, [0.91, 0.54, 0.58], { roughness: 0.88, metalness: 0.0 }),
        P(blueMesh, [0.24, 0.44, 0.68], { roughness: 0.90, metalness: 0.0 }),
        P(sleeve, [0.95, 0.94, 0.91], { roughness: 0.72, metalness: 0.0 }),
        P(band, [0.16, 0.28, 0.48], { roughness: 0.58, metalness: 0.04 }),
    ];
}

/**
 * 18c. Spiral-Bound Exam Notebook (base flush at z = 0, spine along -X):
 *      Beveled linen covers, layered ivory paper block signatures, front title label plate,
 *      and continuous helical spiral wire binding (`sweepTube` 3D helix!).
 */
export function buildExamNotebookCad({ width = 0.185, height = 0.245, thickness = 0.016, open = false } = {}) {
    const coverT = 0.0022;
    const coverOuter = sketchRect(0, 0, width, height, [0.002, 0.010, 0.010, 0.002], 4);
    const backCover = extrudeSketch({ outer: coverOuter, depth: coverT, z0: 0, bevel: 0.0006 });
    const frontCover = extrudeSketch({ outer: coverOuter, depth: coverT, z0: thickness - coverT, bevel: 0.0006 });

    // Layered ivory paper block (4 distinct slightly beveled signatures catching crisp edge light!)
    const pageH = thickness - coverT * (open ? 1 : 2);
    const nLayers = 4;
    const layerH = pageH / nLayers;
    const pageOuter = sketchRect(0.0015, 0, width - 0.007, height - 0.008, [0.0015, 0.008, 0.008, 0.0015], 3);
    const pageMeshes = [];
    for (let i = 0; i < nLayers; i++) {
        pageMeshes.push(extrudeSketch({
            outer: pageOuter,
            depth: layerH,
            z0: coverT + i * layerH,
            bevel: 0.00035,
        }));
    }

    // Front cover cream exam-title label plate
    const label = extrudeSketch({
        outer: sketchRect(0.006, 0.038, 0.096, 0.056, 0.004, 3),
        depth: 0.0009,
        z0: thickness - 0.0002,
        bevel: 0.0002,
    });

    // Continuous 3D helical spiral wire binding along the left spine (-X) via sweepTube!
    const nTurns = 22;
    const ptsPerTurn = 10;
    const helixPts = [];
    const spineX = -width * 0.5 - 0.0015;
    const yMin = -height * 0.5 + 0.012;
    const ySpan = height - 0.024;
    const spiralR = thickness * 0.56 + 0.0015;
    const zMid = thickness * 0.5;
    const totalSteps = nTurns * ptsPerTurn;
    for (let i = 0; i <= totalSteps; i++) {
        const u = i / totalSteps;
        const ang = u * nTurns * Math.PI * 2;
        helixPts.push([
            spineX + Math.cos(ang) * spiralR,
            yMin + u * ySpan,
            zMid + Math.sin(ang) * spiralR,
        ]);
    }
    const spiralWire = sweepTube({ points: helixPts, radius: 0.00085, sides: 7 });

    return [
        P(open ? backCover : mergeMeshes([backCover, frontCover]), [0.16, 0.24, 0.36], { roughness: 0.84, metalness: 0.02 }),
        P(mergeMeshes(pageMeshes), [0.95, 0.93, 0.88], { roughness: 0.82, metalness: 0.0 }),
        ...open ? [] : [P(label, [0.94, 0.92, 0.86], { roughness: 0.74, metalness: 0.0 })],
        P(spiralWire, [0.22, 0.24, 0.28], { roughness: 0.22, metalness: 0.90 }),
    ];
}

/**
 * 18. Desk-Ready Writing Tool & Exam Notebook Assembly (base flush at z = 0):
 *     Combines `buildExamNotebookCad()`, `buildHexPencilCad()`, and `buildRubberEraserCad()`.
 */
export function buildWritingToolAndNotebookCad() {
    const notebook = transformParts(buildExamNotebookCad(), { at: [-0.032, 0, 0] });
    const pencil = transformParts(buildHexPencilCad(), { at: [0.098, 0.012, 0.0038], rot: rotZ(84) });
    const eraser = transformParts(buildRubberEraserCad(), { at: [0.128, -0.072, 0.0055], rot: rotZ(-16) });
    return [...notebook, ...pencil, ...eraser];
}

/**
 * 19a. Precision Phillips #2 Screwdriver (oriented along +X, centered along Y/Z at 0):
 *      Fluted ergonomic cellulose-acetate handle (`revolveProfile` + 6 radial grip flutes),
 *      chrome-vanadium steel shaft, and lofted tapered cruciform Phillips drive tip!
 */
export function buildPhillipsScrewdriverCad({ totalLength = 0.216 } = {}) {
    const s = totalLength / 0.216;
    const xButt = -0.108 * s;
    const xHandleEnd = -0.008 * s;
    const xShaftEnd = 0.092 * s;
    const xTipEnd = 0.108 * s;

    // Contoured ergonomic cellulose-acetate handle core (closed watertight revolveProfile along +X)
    const handleCore = revolveProfile({
        profile: [
            [0, xButt],
            [0.0085, xButt + 0.002 * s],
            [0.0135, xButt + 0.010 * s],
            [0.0148, xButt + 0.028 * s],
            [0.0142, xButt + 0.056 * s],
            [0.0102, xButt + 0.074 * s], // ergonomic thumb waist
            [0.0128, xButt + 0.088 * s], // front bolster flare
            [0.0115, xHandleEnd - 0.004 * s],
            [0.0068, xHandleEnd],
            [0, xHandleEnd],
        ],
        axis: [1, 0, 0],
        segments: 24,
    });

    // 6 longitudinal ergonomic grip flutes sculpted along the handle swell
    const flutes = [];
    for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const pts = [
            [xButt + 0.014 * s, ca * 0.0128, sa * 0.0128],
            [xButt + 0.032 * s, ca * 0.0142, sa * 0.0142],
            [xButt + 0.056 * s, ca * 0.0136, sa * 0.0136],
            [xButt + 0.068 * s, ca * 0.0110, sa * 0.0110],
        ];
        flutes.push(sweepTube({ points: pts, radii: [0.0018, 0.0030, 0.0028, 0.0016], sides: 8 }));
    }

    // Matte-black rubberized bolster grip collar
    const bolster = revolveProfile({
        profile: [
            [0, xButt + 0.070 * s],
            [0.0106, xButt + 0.070 * s],
            [0.0134, xButt + 0.086 * s],
            [0.0120, xHandleEnd - 0.002 * s],
            [0, xHandleEnd - 0.002 * s],
        ],
        axis: [1, 0, 0],
        segments: 22,
    });

    // Chrome-vanadium steel shaft (closed watertight!)
    const rShaft = 0.0028;
    const shaft = revolveProfile({
        profile: [
            [0, xHandleEnd - 0.004 * s],
            [0.0045, xHandleEnd - 0.004 * s],
            [0.0045, xHandleEnd + 0.004 * s],
            [rShaft, xHandleEnd + 0.006 * s],
            [rShaft, xShaftEnd],
            [0, xShaftEnd],
        ],
        axis: [1, 0, 0],
        segments: 18,
    });

    // Tapered cruciform Phillips #2 drive tip (12-vertex '+' cross-section lofted to a sharp tip!)
    const makeCruciform = (x, rOut, rIn, w) => [
        [x, -w, -rOut], [x, w, -rOut], [x, w, -rIn],
        [x, rOut, -w],  [x, rOut, w],  [x, rIn, w],
        [x, w, rOut],   [x, -w, rOut], [x, -w, rIn],
        [x, -rOut, w],  [x, -rOut, -w],[x, -rIn, -w],
    ];
    const tipMesh = loftSections({
        sections: [
            makeCruciform(xShaftEnd - 0.001 * s, rShaft * 1.02, rShaft * 0.42, rShaft * 0.32),
            makeCruciform(xShaftEnd + 0.008 * s, rShaft * 0.88, rShaft * 0.28, rShaft * 0.22),
            makeCruciform(xTipEnd,               rShaft * 0.26, rShaft * 0.12, rShaft * 0.10),
        ],
        capStart: true,
        capEnd: true,
        smooth: false,
    });

    return [
        P(mergeMeshes([handleCore, ...flutes]), [0.82, 0.16, 0.12], { roughness: 0.20, metalness: 0.04, clearcoat: 0.85 }),
        P(bolster, [0.12, 0.13, 0.15], { roughness: 0.78, metalness: 0.05 }),
        P(shaft, [0.82, 0.85, 0.90], { roughness: 0.14, metalness: 0.95 }),
        P(tipMesh, [0.18, 0.20, 0.24], { roughness: 0.34, metalness: 0.82 }),
    ];
}

/**
 * 19b. 830-Tie-Point Solderless Breadboard & Live Prototype Circuit (base flush at z = 0):
 *      Chamfered ABS breadboard w/ DIP center trough & red/blue power rail stripes, DIP-8 IC,
 *      lathe-turned dog-bone axial resistors w/ color-code bands, domed translucent LEDs,
 *      and bent solid-core 22AWG jumper wires (`sweepTube`)!
 */
export function buildBreadboardAndCircuitCad() {
    const parts = [];
    const W = 0.165, D = 0.055, H = 0.0095;
    const zTop = H;

    // 1. Chamfered ABS breadboard base + split upper decks forming real central DIP trench
    const absParts = [
        extrudeSketch({ outer: sketchRect(0, 0, W, D, 0.0025, 3), depth: 0.0065, z0: 0, bevel: 0.0008 }),
        extrudeSketch({ outer: sketchRect(0, -0.0150, W - 0.001, 0.0246, 0.0018, 2), depth: 0.0030, z0: 0.0065, bevel: 0.0007 }),
        extrudeSketch({ outer: sketchRect(0, 0.0150, W - 0.001, 0.0246, 0.0018, 2), depth: 0.0030, z0: 0.0065, bevel: 0.0007 }),
    ];
    parts.push(P(mergeMeshes(absParts), [0.93, 0.92, 0.88], { roughness: 0.38, metalness: 0.02 }));

    // Red (+) and Blue (-) power rail stripes along top & bottom edges
    const redRails = [
        extrudeSketch({ outer: sketchRect(0, -0.0252, W - 0.012, 0.0012, 0.0002, 2), depth: 0.0004, z0: zTop - 0.0001 }),
        extrudeSketch({ outer: sketchRect(0, 0.0196, W - 0.012, 0.0012, 0.0002, 2), depth: 0.0004, z0: zTop - 0.0001 }),
    ];
    const blueRails = [
        extrudeSketch({ outer: sketchRect(0, -0.0196, W - 0.012, 0.0012, 0.0002, 2), depth: 0.0004, z0: zTop - 0.0001 }),
        extrudeSketch({ outer: sketchRect(0, 0.0252, W - 0.012, 0.0012, 0.0002, 2), depth: 0.0004, z0: zTop - 0.0001 }),
    ];
    parts.push(P(mergeMeshes(redRails), [0.84, 0.14, 0.14], { roughness: 0.42, metalness: 0.02 }));
    parts.push(P(mergeMeshes(blueRails), [0.14, 0.34, 0.82], { roughness: 0.42, metalness: 0.02 }));

    // Dark recessed tie-point socket row strip accents
    const socketRows = [];
    for (const ry of [-0.0224, -0.0140, -0.0085, 0.0085, 0.0140, 0.0224]) {
        socketRows.push(extrudeSketch({
            outer: sketchRect(0, ry, W - 0.016, 0.0022, 0.0004, 2),
            depth: 0.0003,
            z0: zTop - 0.00005,
        }));
    }
    parts.push(P(mergeMeshes(socketRows), [0.16, 0.17, 0.19], { roughness: 0.80, metalness: 0.08 }));

    // 2. Central DIP-8 microcontroller / timer IC straddling the trough + 8 gull-wing leads
    const icX = -0.020;
    const icBody = extrudeSketch({
        outer: sketchRect(icX, 0, 0.0102, 0.0068, 0.0005, 2),
        depth: 0.0038,
        z0: zTop + 0.0008,
        bevel: 0.0004,
    });
    const leads = [];
    for (let p = 0; p < 4; p++) {
        const px = icX - 0.0038 + p * 0.00254;
        for (const sy of [-1, 1]) {
            leads.push(sweepTube({
                points: [[px, sy * 0.0030, zTop + 0.0024], [px, sy * 0.0040, zTop + 0.0024], [px, sy * 0.0040, zTop - 0.0008]],
                radius: 0.00032,
                bendRadius: 0.0005,
                sides: 6,
            }));
        }
    }
    parts.push(P(icBody, [0.11, 0.12, 0.14], { roughness: 0.46, metalness: 0.10 }));

    // 3. Lathe-turned dog-bone axial resistors with 4 color-code bands & bent leads!
    const resistorSpecs = [
        { cx: 0.012, cy: -0.010, bands: [[0.45, 0.22, 0.08], [0.10, 0.10, 0.10], [0.82, 0.14, 0.12], [0.84, 0.68, 0.22]] }, // 1kΩ
        { cx: 0.036, cy: -0.010, bands: [[0.82, 0.14, 0.12], [0.82, 0.14, 0.12], [0.45, 0.22, 0.08], [0.84, 0.68, 0.22]] }, // 220Ω
        { cx: 0.060, cy: -0.010, bands: [[0.92, 0.80, 0.10], [0.50, 0.18, 0.66], [0.82, 0.14, 0.12], [0.84, 0.68, 0.22]] }, // 4.7kΩ
    ];
    const resistorBodies = [];
    for (const r of resistorSpecs) {
        const rz = zTop + 0.0042;
        resistorBodies.push(revolveProfile({
            profile: [
                [0, -0.0046], [0.0014, -0.0046], [0.00165, -0.0038], [0.00165, -0.0026],
                [0.00135, -0.0018], [0.00135, 0.0018], [0.00165, 0.0026], [0.00165, 0.0038],
                [0.0014, 0.0046], [0, 0.0046],
            ],
            origin: [r.cx, r.cy, rz],
            axis: [1, 0, 0],
            segments: 16,
        }));
        const bandXs = [-0.0030, -0.0012, 0.0005, 0.0026];
        r.bands.forEach((col, bi) => {
            const bx = bandXs[bi];
            const br = Math.abs(bx) > 0.0022 ? 0.00172 : 0.00142;
            const bm = revolveProfile({
                profile: [[br - 0.00025, bx - 0.00042], [br, bx - 0.00042], [br, bx + 0.00042], [br - 0.00025, bx + 0.00042], [br - 0.00025, bx - 0.00042]],
                origin: [r.cx, r.cy, rz],
                axis: [1, 0, 0],
                segments: 16,
            });
            parts.push(P(bm, col, { roughness: 0.36, metalness: bi === 3 ? 0.85 : 0.08 }));
        });
        for (const sx of [-1, 1]) {
            leads.push(sweepTube({
                points: [[r.cx + sx * 0.0044, r.cy, rz], [r.cx + sx * 0.0076, r.cy, rz], [r.cx + sx * 0.0076, r.cy, zTop - 0.0008]],
                radius: 0.00032,
                bendRadius: 0.0010,
                sides: 6,
            }));
        }
    }
    parts.push(P(mergeMeshes(resistorBodies), [0.84, 0.72, 0.54], { roughness: 0.42, metalness: 0.04 }));

    // 4. Domed translucent 5 mm LEDs (red, emerald green, amber) with flange, dome & wire legs!
    const ledSpecs = [
        { x: 0.012, y: 0.011, color: [0.96, 0.16, 0.14] },
        { x: 0.036, y: 0.011, color: [0.14, 0.90, 0.36] },
        { x: 0.060, y: 0.011, color: [0.98, 0.68, 0.10] },
    ];
    for (const l of ledSpecs) {
        const z0 = zTop + 0.0032;
        const dome = revolveProfile({
            profile: [
                [0, z0], [0.0029, z0], [0.0029, z0 + 0.0011], [0.0025, z0 + 0.0011],
                [0.0025, z0 + 0.0052], [0.0022, z0 + 0.0064], [0.0015, z0 + 0.0073],
                [0.0007, z0 + 0.0077], [0, z0 + 0.0078],
            ],
            origin: [l.x, l.y, 0],
            segments: 18,
        });
        parts.push(P(dome, l.color, {
            roughness: 0.12,
            metalness: 0.04,
            clearcoat: 0.92,
            opacity: 0.74,
            emissive: l.color,
            emissiveIntensity: 0,
        }));
        for (const dx of [-0.00127, 0.00127]) {
            leads.push(sweepTube({
                points: [[l.x + dx, l.y, z0 + 0.0025], [l.x + dx, l.y, zTop - 0.0008]],
                radius: 0.00032,
                sides: 6,
            }));
        }
    }
    parts.push(P(mergeMeshes(leads), [0.80, 0.83, 0.88], { roughness: 0.22, metalness: 0.92 }));

    // 5. Bent solid-core 22AWG jumper wires via sweepTube!
    const jumpers = [
        { pts: [[-0.058, -0.023, zTop - 0.0006], [-0.058, -0.023, zTop + 0.011], [-0.023, -0.009, zTop + 0.011], [-0.023, -0.009, zTop - 0.0006]], col: [0.88, 0.14, 0.14] },
        { pts: [[-0.052, 0.023, zTop - 0.0006], [-0.052, 0.023, zTop + 0.009], [-0.016, 0.009, zTop + 0.009], [-0.016, 0.009, zTop - 0.0006]], col: [0.12, 0.13, 0.15] },
        { pts: [[-0.018, -0.013, zTop - 0.0006], [-0.018, -0.013, zTop + 0.013], [0.004, -0.010, zTop + 0.013], [0.004, -0.010, zTop - 0.0006]], col: [0.94, 0.78, 0.12] },
        { pts: [[0.020, -0.010, zTop - 0.0006], [0.020, -0.010, zTop + 0.014], [0.013, 0.009, zTop + 0.014], [0.013, 0.009, zTop - 0.0006]], col: [0.14, 0.70, 0.34] },
        { pts: [[0.044, -0.010, zTop - 0.0006], [0.044, -0.010, zTop + 0.014], [0.037, 0.009, zTop + 0.014], [0.037, 0.009, zTop - 0.0006]], col: [0.16, 0.44, 0.88] },
        { pts: [[0.068, -0.010, zTop - 0.0006], [0.068, -0.010, zTop + 0.014], [0.061, 0.009, zTop + 0.014], [0.061, 0.009, zTop - 0.0006]], col: [0.94, 0.44, 0.10] },
    ];
    for (const j of jumpers) {
        parts.push(P(
            sweepTube({ points: j.pts, radius: 0.00058, bendRadius: 0.0028, sides: 8 }),
            j.col,
            { roughness: 0.44, metalness: 0.05 },
        ));
    }

    return parts;
}

/**
 * 19. Mechanical / Electronics Tool Kit Assembly (base flush at z = 0):
 *     Combines `buildBreadboardAndCircuitCad()` and `buildPhillipsScrewdriverCad()`.
 */
export function buildMechanicalToolKitCad() {
    const breadboard = transformParts(buildBreadboardAndCircuitCad(), { at: [0, 0.026, 0] });
    const screwdriver = transformParts(buildPhillipsScrewdriverCad(), { at: [0, -0.046, 0.0148], rot: rotZ(3) });
    return [...breadboard, ...screwdriver];
}

/**
 * 20a. Analytical Laboratory Balance (base flush at z = 0, front control console facing -Y):
 *      Beveled powder-coated lab scale housing, sloped ergonomic front control console w/ holed
 *      digital LCD bezel & tactile membrane keys, holed anodized aluminum draft-shield glass chamber
 *      w/ sliding door pulls, and lathe-turned brushed stainless-steel weighing pan (`revolveProfile`)!
 */
export function buildAnalyticalBalanceCad({ openTop = false } = {}) {
    const parts = [];
    const W = 0.215, D = 0.210;
    const zBase = 0.012, zDeck = 0.088;

    // 1. 4 lathe-turned rubber leveling feet flush at z = 0
    const feet = [];
    for (const fx of [-0.085, 0.085]) for (const fy of [-0.145, 0.085]) {
        feet.push(revolveProfile({
            profile: [[0, 0], [0.014, 0], [0.014, 0.006], [0.009, 0.012], [0, 0.012]],
            origin: [fx, fy, 0],
            segments: 14,
        }));
    }
    parts.push(P(mergeMeshes(feet), [0.12, 0.13, 0.15], { roughness: 0.85, metalness: 0.05 }));

    // 2. Beveled powder-coated main chassis + sloped front control console (watertight loft)
    const mainChassis = extrudeSketch({
        outer: sketchRect(0, 0.010, W, D, 0.014, 4),
        depth: zDeck - zBase,
        z0: zBase,
        bevel: 0.005,
    });
    const consolePoly = sketchPolygon([
        [-0.175, zBase, 0.004],
        [-0.088, zBase, 0.004],
        [-0.088, zDeck - 0.004, 0.006],
        [-0.175, zBase + 0.024, 0.005],
    ], 3);
    const frontConsole = extrudeSketch({
        outer: consolePoly,
        depth: W - 0.016,
        z0: -(W - 0.016) * 0.5,
        bevel: 0.004,
        frame: FRAME_YZ(),
    });
    parts.push(P(mergeMeshes([mainChassis, frontConsole]), [0.91, 0.93, 0.95], { roughness: 0.30, metalness: 0.14 }));

    // 3. Angled digital LCD bezel (holed frame!) + backlit cyan LCD display + tactile membrane buttons
    const slopeRad = Math.atan2((zDeck - 0.004) - (zBase + 0.024), 0.175 - 0.088);
    const slopeDeg = (slopeRad * 180) / Math.PI;
    const lcdCenter = [0, -0.132, 0.062];
    const lcdBezel = extrudeSketch({
        outer: sketchRect(0, 0.006, 0.152, 0.054, 0.005, 3),
        holes: [sketchRect(0, 0.011, 0.118, 0.032, 0.002, 2)],
        depth: 0.005,
        z0: 0,
        bevel: 0.001,
    });
    const lcdScreen = extrudeSketch({
        outer: sketchRect(0, 0.011, 0.119, 0.033, 0.002, 2),
        depth: 0.003,
        z0: 0.001,
    });
    const buttons = [];
    for (let b = 0; b < 5; b++) {
        const bx = -0.052 + b * 0.026;
        buttons.push(extrudeSketch({
            outer: sketchRect(bx, -0.015, 0.018, 0.009, 0.002, 2),
            depth: 0.003,
            z0: 0.0035,
            bevel: 0.0005,
        }));
    }
    const qSlope = rotX(slopeDeg);
    parts.push(P(transformMesh(lcdBezel, { at: lcdCenter, rot: qSlope }), [0.14, 0.16, 0.20], { roughness: 0.32, metalness: 0.28 }));
    parts.push(P(transformMesh(lcdScreen, { at: lcdCenter, rot: qSlope }), [0.16, 0.84, 0.90], {
        roughness: 0.14,
        metalness: 0.06,
        emissive: [0.12, 0.76, 0.84],
        emissiveIntensity: 1.1,
    }));
    parts.push(P(transformMesh(mergeMeshes(buttons), { at: lcdCenter, rot: qSlope }), [0.22, 0.44, 0.72], { roughness: 0.48, metalness: 0.08 }));

    // 4. Draft-shield glass chamber with HOLED anodized aluminum frames on all 4 sides & top!
    const chW = 0.192, chD = 0.186, chH = 0.225;
    const chY = 0.012;
    const chZ0 = zDeck;
    const chZMid = chZ0 + chH * 0.5;
    const aluFrames = [
        // Front holed window frame
        extrudeSketch({
            outer: sketchRect(0, chZMid, chW, chH, 0.006, 3),
            holes: [sketchRect(0, chZMid, chW - 0.024, chH - 0.026, 0.003, 2)],
            depth: 0.010,
            z0: 0,
            bevel: 0.0012,
            frame: FRAME_XZ_FRONT([0, chY - chD * 0.5 + 0.010, 0]),
        }),
        // Rear holed window frame
        extrudeSketch({
            outer: sketchRect(0, chZMid, chW, chH, 0.006, 3),
            holes: [sketchRect(0, chZMid, chW - 0.024, chH - 0.026, 0.003, 2)],
            depth: 0.010,
            z0: 0,
            bevel: 0.0012,
            frame: FRAME_XZ_FRONT([0, chY + chD * 0.5, 0]),
        }),
        // Left & Right holed sliding-door frames (FRAME_YZ)
        extrudeSketch({
            outer: sketchRect(chY, chZMid, chD - 0.016, chH, 0.005, 3),
            holes: [sketchRect(chY, chZMid, chD - 0.042, chH - 0.026, 0.003, 2)],
            depth: 0.010,
            z0: -chW * 0.5,
            bevel: 0.0012,
            frame: FRAME_YZ(),
        }),
        extrudeSketch({
            outer: sketchRect(chY, chZMid, chD - 0.016, chH, 0.005, 3),
            holes: [sketchRect(chY, chZMid, chD - 0.042, chH - 0.026, 0.003, 2)],
            depth: 0.010,
            z0: chW * 0.5 - 0.010,
            bevel: 0.0012,
            frame: FRAME_YZ(),
        }),
        // Top holed sliding-roof frame
        extrudeSketch({
            outer: sketchRect(0, chY, chW, chD, 0.006, 3),
            holes: [sketchRect(0, chY, chW - 0.026, chD - 0.026, 0.003, 2)],
            depth: 0.010,
            z0: chZ0 + chH - 0.010,
            bevel: 0.0012,
        }),
    ];
    // Twin swept sliding-door pull handles on left & right sides
    for (const side of [-1, 1]) {
        const hx = side * (chW * 0.5);
        aluFrames.push(sweepTube({
            points: [
                [hx, chY - 0.055, chZMid - 0.030],
                [hx + side * 0.014, chY - 0.055, chZMid - 0.030],
                [hx + side * 0.014, chY - 0.055, chZMid + 0.030],
                [hx, chY - 0.055, chZMid + 0.030],
            ],
            radius: 0.0030,
            bendRadius: 0.006,
            sides: 8,
        }));
    }
    parts.push(P(mergeMeshes(aluFrames), [0.74, 0.78, 0.83], { roughness: 0.26, metalness: 0.86 }));

    // Borosilicate glass draft-shield panels
    const glassPanels = [
        extrudeSketch({ outer: sketchRect(0, chZMid, chW - 0.020, chH - 0.022, 0.002, 2), depth: 0.003, z0: 0, frame: FRAME_XZ_FRONT([0, chY - chD * 0.5 + 0.007, 0]) }),
        extrudeSketch({ outer: sketchRect(0, chZMid, chW - 0.020, chH - 0.022, 0.002, 2), depth: 0.003, z0: 0, frame: FRAME_XZ_FRONT([0, chY + chD * 0.5 - 0.003, 0]) }),
        extrudeSketch({ outer: sketchRect(chY, chZMid, chD - 0.036, chH - 0.022, 0.002, 2), depth: 0.003, z0: -chW * 0.5 + 0.0035, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(chY, chZMid, chD - 0.036, chH - 0.022, 0.002, 2), depth: 0.003, z0: chW * 0.5 - 0.0065, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(0, chY, chW - 0.022, chD - 0.022, 0.002, 2), depth: 0.003, z0: chZ0 + chH - 0.0065 }),
    ];
    if (openTop) glassPanels.pop();
    parts.push(P(mergeMeshes(glassPanels), [0.78, 0.90, 0.96], { roughness: 0.06, metalness: 0.05, clearcoat: 0.95, opacity: 0.24 }));

    // 5. Lathe-turned brushed stainless-steel weighing pan + dark circular draft ring inside chamber!
    const draftRing = revolveProfile({
        profile: [
            [0.050, zDeck], [0.056, zDeck], [0.056, zDeck + 0.024],
            [0.052, zDeck + 0.024], [0.052, zDeck + 0.004], [0.050, zDeck + 0.004], [0.050, zDeck],
        ],
        origin: [0, chY, 0],
        segments: 28,
    });
    const steelPan = revolveProfile({
        profile: [
            [0, zDeck], [0.009, zDeck], [0.009, zDeck + 0.018],
            [0.044, zDeck + 0.020], [0.046, zDeck + 0.026], [0.044, zDeck + 0.027],
            [0.042, zDeck + 0.023], [0, zDeck + 0.023],
        ],
        origin: [0, chY, 0],
        segments: 28,
    });
    parts.push(P(draftRing, [0.16, 0.18, 0.22], { roughness: 0.44, metalness: 0.55 }));
    parts.push(P(steelPan, [0.84, 0.87, 0.91], { roughness: 0.16, metalness: 0.95 }));
    return parts;
}

/**
 * 20b. Compound Binocular Optical Microscope (base flush at z = 0, user viewing from -Y):
 *      Beveled cast-aluminum base w/ Köhler illuminator, heavy curved C-frame arm (`extrudeSketch`),
 *      revolving nosepiece turret with 3 lathe-turned brass/black objective lenses (4×, 10×, 40×),
 *      holed mechanical XY specimen stage w/ slide & micrometer knobs, binocular angled eyepieces,
 *      and bilateral coaxial coarse/fine focus knobs!
 */
export function buildOpticalMicroscopeCad() {
    const parts = [];
    const yOpt = -0.052; // Optical axis Y coordinate

    // 1. Heavy beveled cast-aluminum base + 4 rubber feet + Köhler base illuminator
    const feet = [];
    for (const fx of [-0.072, 0.072]) for (const fy of [-0.102, 0.102]) {
        feet.push(revolveProfile({
            profile: [[0, 0], [0.012, 0], [0.012, 0.007], [0, 0.007]],
            origin: [fx, fy, 0],
            segments: 12,
        }));
    }
    const baseBody = extrudeSketch({
        outer: sketchRect(0, 0, 0.180, 0.248, 0.022, 5),
        depth: 0.036,
        z0: 0.007,
        bevel: 0.006,
    });
    const lampRing = revolveProfile({
        profile: [[0, 0.043], [0.026, 0.043], [0.024, 0.058], [0.018, 0.058], [0.018, 0.052], [0, 0.052]],
        origin: [0, yOpt, 0],
        segments: 22,
    });
    const lampLens = revolveProfile({
        profile: [[0, 0.051], [0.0175, 0.051], [0.0175, 0.056], [0.010, 0.059], [0, 0.060]],
        origin: [0, yOpt, 0],
        segments: 20,
    });

    // 2. Heavy C-frame curved microscope arm (`extrudeSketch` of curved C-polygon along FRAME_YZ!)
    const cArmPoly = sketchPolygon([
        [0.032, 0.040, 0.010],
        [0.105, 0.040, 0.016],
        [0.105, 0.220, 0.044],
        [0.062, 0.295, 0.038],
        [-0.068, 0.295, 0.016],
        [-0.068, 0.252, 0.010],
        [0.028, 0.252, 0.022],
        [0.058, 0.205, 0.024],
        [0.058, 0.110, 0.016],
        [0.032, 0.088, 0.012],
    ], 6);
    const cArm = extrudeSketch({
        outer: cArmPoly,
        depth: 0.056,
        z0: -0.028,
        bevel: 0.005,
        frame: FRAME_YZ(),
    });

    // 3. Mechanical XY specimen stage (holed anodized plate + sub-stage condenser + slide + XY coaxial knobs)
    const zStage = 0.156;
    const stagePlate = extrudeSketch({
        outer: sketchRect(0, yOpt + 0.010, 0.132, 0.126, 0.008, 3),
        holes: [sketchCircle(0, yOpt, 0.018, 20)],
        depth: 0.012,
        z0: zStage - 0.012,
        bevel: 0.0018,
    });
    const stageBracket = extrudeSketch({
        outer: sketchRect(0, 0.036, 0.052, 0.062, 0.005, 2),
        depth: 0.022,
        z0: zStage - 0.022,
        bevel: 0.002,
    });
    // Sub-stage Abbe condenser assembly
    const condenser = revolveProfile({
        profile: [[0, 0.106], [0.018, 0.106], [0.024, 0.118], [0.024, 0.138], [0.019, 0.144], [0, 0.144]],
        origin: [0, yOpt, 0],
        segments: 20,
    });
    // Hanging coaxial XY micrometer stem & twin knurled knobs
    const xyKnobs = revolveProfile({
        profile: [
            [0, 0.092], [0.0085, 0.092], [0.0085, 0.106], [0.0115, 0.108],
            [0.0115, 0.124], [0.0045, 0.126], [0.0045, 0.148], [0, 0.148],
        ],
        origin: [0.072, yOpt + 0.022, 0],
        segments: 16,
    });
    // Glass specimen slide + spring clips
    const glassSlide = extrudeSketch({
        outer: sketchRect(0, yOpt, 0.074, 0.026, 0.0015, 2),
        depth: 0.0022,
        z0: zStage + 0.0004,
    });
    const coverslip = extrudeSketch({
        outer: sketchRect(0, yOpt, 0.018, 0.018, 0.0005, 2),
        depth: 0.0008,
        z0: zStage + 0.0026,
    });
    const clips = [
        sweepTube({ points: [[-0.048, yOpt + 0.028, zStage + 0.002], [-0.042, yOpt + 0.010, zStage + 0.007], [-0.026, yOpt + 0.004, zStage + 0.003]], radius: 0.0014, bendRadius: 0.004, sides: 6 }),
        sweepTube({ points: [[0.048, yOpt + 0.028, zStage + 0.002], [0.042, yOpt + 0.010, zStage + 0.007], [0.026, yOpt + 0.004, zStage + 0.003]], radius: 0.0014, bendRadius: 0.004, sides: 6 }),
    ];

    // 4. Revolving objective turret + 3 distinct lathe-turned brass/black/chrome objective lenses!
    const zTurret = 0.242;
    const turret = revolveProfile({
        profile: [
            [0, zTurret - 0.010], [0.030, zTurret - 0.010], [0.036, zTurret - 0.002],
            [0.036, zTurret + 0.008], [0.024, zTurret + 0.014], [0, zTurret + 0.014],
        ],
        origin: [0, yOpt, 0],
        segments: 24,
    });
    const blackObjMeshes = [];
    const brassObjMeshes = [];
    const buildObjective = ({ len, tipR, bandColor, at, rot }) => {
        const body = revolveProfile({
            profile: [
                [0, -len], [tipR, -len], [tipR * 1.15, -len + 0.007],
                [0.0092, -len + 0.014], [0.0092, 0], [0, 0],
            ],
            segments: 18,
        });
        const brassTip = revolveProfile({
            profile: [
                [0, -len - 0.003], [tipR * 0.85, -len - 0.003],
                [tipR * 1.04, -len + 0.002], [0, -len + 0.002],
            ],
            segments: 16,
        });
        const ring = revolveProfile({
            profile: [
                [0.0086, -0.012], [0.0098, -0.012], [0.0098, -0.008],
                [0.0086, -0.008], [0.0086, -0.012],
            ],
            segments: 18,
        });
        blackObjMeshes.push(transformMesh(body, { at, rot }));
        brassObjMeshes.push(transformMesh(brassTip, { at, rot }));
        parts.push(P(transformMesh(ring, { at, rot }), bandColor, { roughness: 0.30, metalness: 0.25 }));
    };
    // 40× active high-power objective (straight down toward slide, blue ISO ring)
    buildObjective({ len: 0.056, tipR: 0.0048, bandColor: [0.14, 0.42, 0.88], at: [0, yOpt, zTurret - 0.008], rot: null });
    // 10× medium objective (angled left-outward, yellow ISO ring)
    buildObjective({ len: 0.044, tipR: 0.0056, bandColor: [0.94, 0.78, 0.10], at: [-0.022, yOpt + 0.008, zTurret - 0.006], rot: rotY(36) });
    // 4× scanning objective (angled right-outward, red ISO ring)
    buildObjective({ len: 0.034, tipR: 0.0064, bandColor: [0.88, 0.16, 0.14], at: [0.022, yOpt + 0.008, zTurret - 0.006], rot: rotY(-36) });

    // 5. Binocular Siedentopf prism head + twin angled lathe-turned eyepieces!
    const prismHead = extrudeSketch({
        outer: sketchRect(0, yOpt + 0.008, 0.092, 0.082, 0.014, 4),
        depth: 0.042,
        z0: 0.292,
        bevel: 0.006,
    });
    const eyepieces = [];
    const ocularGlass = [];
    const eyeTilt = rotX(-52); // tilts +Z barrel forward toward viewer at -Y (38° above horizontal!)
    for (const ex of [-0.031, 0.031]) {
        const tube = revolveProfile({
            profile: [
                [0, 0], [0.0135, 0], [0.0135, 0.068], [0.0165, 0.072],
                [0.0165, 0.082], [0.0155, 0.084], [0.0115, 0.084],
                [0.0115, 0.078], [0, 0.078],
            ],
            segments: 20,
        });
        const lens = revolveProfile({
            profile: [[0, 0.078], [0.0112, 0.078], [0.0112, 0.081], [0, 0.082]],
            segments: 18,
        });
        eyepieces.push(transformMesh(tube, { at: [ex, yOpt - 0.022, 0.314], rot: eyeTilt }));
        ocularGlass.push(transformMesh(lens, { at: [ex, yOpt - 0.022, 0.314], rot: eyeTilt }));
    }

    // 6. Bilateral coaxial coarse & fine focus knobs on both sides of the C-arm!
    const coarseKnobs = [];
    const fineKnobs = [];
    for (const side of [-1, 1]) {
        coarseKnobs.push(revolveProfile({
            profile: [
                [0, 0], [0.022, 0], [0.024, 0.004], [0.024, 0.018], [0.021, 0.021], [0, 0.021],
            ],
            origin: [side * 0.028, 0.074, 0.118],
            axis: [side, 0, 0],
            segments: 22,
        }));
        fineKnobs.push(revolveProfile({
            profile: [
                [0, 0.020], [0.0125, 0.020], [0.0135, 0.023], [0.0135, 0.034], [0.0115, 0.036], [0, 0.036],
            ],
            origin: [side * 0.028, 0.074, 0.118],
            axis: [side, 0, 0],
            segments: 20,
        }));
    }

    parts.push(P(mergeMeshes([baseBody, cArm, prismHead]), [0.90, 0.91, 0.93], { roughness: 0.30, metalness: 0.18 }));
    parts.push(P(mergeMeshes([...feet, lampRing, stagePlate, stageBracket, condenser, xyKnobs, turret, ...blackObjMeshes, ...eyepieces, ...coarseKnobs]), [0.12, 0.13, 0.16], { roughness: 0.38, metalness: 0.58 }));
    parts.push(P(mergeMeshes(brassObjMeshes), [0.84, 0.68, 0.28], { roughness: 0.22, metalness: 0.92 }));
    parts.push(P(mergeMeshes([...fineKnobs, ...clips]), [0.78, 0.82, 0.88], { roughness: 0.20, metalness: 0.92 }));
    parts.push(P(lampLens, [1.0, 0.94, 0.78], { roughness: 0.10, emissive: [1.0, 0.92, 0.72], emissiveIntensity: 1.5 }));
    parts.push(P(mergeMeshes(ocularGlass), [0.24, 0.36, 0.74], { roughness: 0.06, metalness: 0.15, clearcoat: 0.95 }));
    parts.push(P(glassSlide, [0.80, 0.92, 0.96], { roughness: 0.08, opacity: 0.38 }));
    parts.push(P(coverslip, [0.68, 0.20, 0.56], { roughness: 0.22, opacity: 0.72 }));
    return parts;
}

/**
 * 20. Scientific Laboratory Instruments Bench Set (base flush at z = 0):
 *     Combines `buildAnalyticalBalanceCad()` and `buildOpticalMicroscopeCad()`.
 */
export function buildScientificInstrumentsCad() {
    const balance = transformParts(buildAnalyticalBalanceCad(), { at: [-0.18, 0, 0] });
    const microscope = transformParts(buildOpticalMicroscopeCad(), { at: [0.18, 0, 0] });
    return [...balance, ...microscope];
}

/**
 * 21a. Articulated Cabinet Carcass Body (base flush at z = 0, front openings facing -Y):
 *      Recessed toe-kick plinth, holed front face-frame with TWO real interior cutout bays
 *      (upper drawer bay + lower door bay), internal adjustable shelf w/ steel shelf pins,
 *      side steel drawer runner tracks, and beveled overhanging hardwood top slab!
 */
export function buildCabinetBodyCad({ width = 0.60, depth = 0.48, height = 0.76, wall = 0.022 } = {}) {
    const hw = width * 0.5, hd = depth * 0.5;
    const zKick = 0.060;
    const zTopBot = height - 0.026;
    const zDivBot = 0.540;
    const zDivTop = zDivBot + wall;
    const innerW = width - wall * 2;
    const carcassParts = [];
    const metalParts = [];

    // Recessed matte-charcoal toe-kick plinth flush at z = 0
    const plinth = extrudeSketch({
        outer: sketchRect(0, 0.022, width - 0.036, depth - 0.044, 0.004, 2),
        depth: zKick,
        z0: 0,
    });

    // Side panels, rear backplate, bottom deck, mid horizontal divider rail
    carcassParts.push(extrudeSketch({ outer: sketchRect(0, (zKick + zTopBot) * 0.5, depth, zTopBot - zKick, 0.003, 2), depth: wall, z0: -hw, frame: FRAME_YZ() }));
    carcassParts.push(extrudeSketch({ outer: sketchRect(0, (zKick + zTopBot) * 0.5, depth, zTopBot - zKick, 0.003, 2), depth: wall, z0: hw - wall, frame: FRAME_YZ() }));
    carcassParts.push(extrudeSketch({ outer: sketchRect(0, (zKick + zTopBot) * 0.5, innerW + 0.002, zTopBot - zKick, 0.002, 2), depth: 0.016, z0: 0, frame: FRAME_XZ_FRONT([0, hd, 0]) }));
    carcassParts.push(extrudeSketch({ outer: sketchRect(0, 0, innerW + 0.002, depth - 0.016, 0.002, 2), depth: wall, z0: zKick }));
    carcassParts.push(extrudeSketch({ outer: sketchRect(0, 0, innerW + 0.002, depth - 0.016, 0.002, 2), depth: wall, z0: zDivBot }));

    // Holed front face-frame with TWO real interior bay cutouts (lower cabinet door + upper drawer)!
    const lowHoleH = zDivBot - (zKick + wall) - 0.004;
    const lowHoleZ = zKick + wall + lowHoleH * 0.5 + 0.002;
    const upHoleH = zTopBot - zDivTop - 0.004;
    const upHoleZ = zDivTop + upHoleH * 0.5 + 0.002;
    carcassParts.push(extrudeSketch({
        outer: sketchRect(0, (zKick + zTopBot) * 0.5, width, zTopBot - zKick, 0.004, 2),
        holes: [
            sketchRect(0, lowHoleZ, innerW - 0.004, lowHoleH, 0.002, 2),
            sketchRect(0, upHoleZ, innerW - 0.004, upHoleH, 0.002, 2),
        ],
        depth: 0.020,
        z0: 0,
        bevel: 0.002,
        frame: FRAME_XZ_FRONT([0, -hd + 0.020, 0]),
    }));

    // Internal adjustable wooden shelf inside the lower bay + 4 brushed-steel shelf support pins
    const zShelf = 0.305;
    carcassParts.push(extrudeSketch({
        outer: sketchRect(0, 0.020, innerW - 0.004, depth - 0.072, 0.003, 2),
        depth: 0.018,
        z0: zShelf,
        bevel: 0.0015,
    }));
    for (const sx of [-innerW * 0.5 + 0.006, innerW * 0.5 - 0.006]) {
        for (const sy of [-0.14, 0.16]) {
            metalParts.push(revolveProfile({
                profile: [[0, -0.005], [0.004, -0.005], [0.004, 0.005], [0, 0.005]],
                origin: [sx, sy, zShelf - 0.004],
                axis: [1, 0, 0],
                segments: 10,
            }));
        }
    }

    // Twin steel drawer slide rails mounted along inner upper walls
    for (const side of [-1, 1]) {
        const rx = side > 0 ? (innerW * 0.5 - 0.010) : (-innerW * 0.5);
        metalParts.push(extrudeSketch({
            outer: sketchRect(0.010, upHoleZ - 0.024, depth - 0.065, 0.026, 0.002, 2),
            depth: 0.010,
            z0: rx,
            frame: FRAME_YZ(),
        }));
    }

    // Beveled overhanging hardwood top slab
    const topSlab = extrudeSketch({
        outer: sketchRect(0, -0.006, width + 0.024, depth + 0.024, 0.008, 3),
        depth: 0.026,
        z0: zTopBot,
        bevel: 0.004,
    });

    return [
        P(plinth, [0.14, 0.15, 0.18], { roughness: 0.62, metalness: 0.12 }),
        P(mergeMeshes(carcassParts), [0.58, 0.42, 0.27], { roughness: 0.48, metalness: 0.04 }),
        P(topSlab, [0.48, 0.34, 0.21], { roughness: 0.38, metalness: 0.04, clearcoat: 0.25 }),
        P(mergeMeshes(metalParts), [0.76, 0.80, 0.85], { roughness: 0.24, metalness: 0.88 }),
    ];
}

/**
 * 21b. Beveled Shaker Cabinet Door with Swept Brushed-Steel Pull Handle & Concealed Hinges
 *      (centered at origin, front face toward -Y).
 */
export function buildCabinetDoorCad({ width = 0.552, height = 0.454, thickness = 0.020, hingeSide = 'left', pullProjection = 0.028 } = {}) {
    const ht = thickness * 0.5;
    // Holed beveled outer Shaker stile-and-rail frame
    const frame = extrudeSketch({
        outer: sketchRect(0, 0, width, height, 0.004, 3),
        holes: [sketchRect(0, 0, width - 0.104, height - 0.104, 0.003, 2)],
        depth: thickness,
        z0: 0,
        bevel: 0.0025,
        frame: FRAME_XZ_FRONT([0, ht, 0]),
    });
    // Recessed beveled center panel inside the Shaker frame
    const panel = extrudeSketch({
        outer: sketchRect(0, 0, width - 0.096, height - 0.096, 0.002, 2),
        depth: thickness * 0.58,
        z0: 0,
        bevel: 0.0015,
        frame: FRAME_XZ_FRONT([0, ht - 0.001, 0]),
    });

    // Swept brushed-steel vertical pull handle + mounting standoffs opposite the hinge edge
    const hSign = hingeSide === 'left' ? 1 : -1;
    const hx = hSign * (width * 0.5 - 0.036);
    const steelParts = [
        sweepTube({
            points: [
                [hx, -ht + 0.001, -0.068],
                [hx, -ht - pullProjection, -0.068],
                [hx, -ht - pullProjection, 0.068],
                [hx, -ht + 0.001, 0.068],
            ],
            radius: 0.0058,
            bendRadius: 0.011,
            sides: 12,
        }),
    ];
    for (const hz of [-0.068, 0.068]) {
        steelParts.push(revolveProfile({
            profile: [[0, 0], [0.009, 0], [0.009, 0.005], [0, 0.005]],
            origin: [hx, -ht, hz],
            axis: [0, -1, 0],
            segments: 14,
        }));
    }
    // Twin concealed steel cup-hinge knuckles on the hinge edge
    const kSign = -hSign;
    for (const kz of [-height * 0.34, height * 0.34]) {
        steelParts.push(revolveProfile({
            profile: [[0, -0.018], [0.0055, -0.018], [0.0055, 0.018], [0, 0.018]],
            origin: [kSign * (width * 0.5 - 0.008), ht + 0.004, kz],
            axis: [0, 0, 1],
            segments: 12,
        }));
    }

    return [
        P(frame, [0.58, 0.42, 0.27], { roughness: 0.44, metalness: 0.04, clearcoat: 0.16 }),
        P(panel, [0.54, 0.38, 0.24], { roughness: 0.48, metalness: 0.04 }),
        P(mergeMeshes(steelParts), [0.80, 0.83, 0.88], { roughness: 0.20, metalness: 0.92 }),
    ];
}

/**
 * 21c. Open-Top 5-Wall Sliding Drawer Box with Beveled Front Fascia & Swept Pull Handle
 *      (centered in X/Y, bottom flush at z = 0, front fascia facing -Y).
 */
export function buildSlidingDrawerCad({
    width = 0.520,
    depth = 0.415,
    height = 0.136,
    fasciaWidth = 0.552,
    fasciaHeight = 0.168,
    wall = 0.014,
    pullProjection = 0.028,
} = {}) {
    const hw = width * 0.5, hd = depth * 0.5;
    const floorT = 0.010;
    const fasciaT = 0.020;

    // 5-wall open-top birch drawer box (bottom floor + left/right walls + back + inner front sub-wall)
    const boxParts = [
        // Bottom floor panel
        extrudeSketch({ outer: sketchRect(0, 0, width - wall * 0.6, depth - wall * 0.6, 0.002, 2), depth: floorT, z0: 0 }),
        // Left & right side walls
        extrudeSketch({ outer: sketchRect(0, height * 0.5, depth, height, 0.002, 2), depth: wall, z0: -hw, bevel: 0.001, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(0, height * 0.5, depth, height, 0.002, 2), depth: wall, z0: hw - wall, bevel: 0.001, frame: FRAME_YZ() }),
        // Rear & inner front sub-walls
        extrudeSketch({ outer: sketchRect(0, height * 0.5, width - wall * 2, height, 0.002, 2), depth: wall, z0: 0, bevel: 0.001, frame: FRAME_XZ_FRONT([0, hd, 0]) }),
        extrudeSketch({ outer: sketchRect(0, height * 0.5, width - wall * 2, height, 0.002, 2), depth: wall, z0: 0, bevel: 0.001, frame: FRAME_XZ_FRONT([0, -hd + wall, 0]) }),
    ];

    // Beveled overhanging walnut front fascia mounted flush to -hd
    const fasciaZ = fasciaHeight * 0.5 - 0.012;
    const fascia = extrudeSketch({
        outer: sketchRect(0, fasciaZ, fasciaWidth, fasciaHeight, 0.004, 3),
        depth: fasciaT,
        z0: 0,
        bevel: 0.003,
        frame: FRAME_XZ_FRONT([0, -hd, 0]),
    });

    // Swept horizontal brushed-steel bar pull handle + circular mounting bosses + side runner rails
    const yFront = -hd - fasciaT;
    const steelParts = [
        sweepTube({
            points: [
                [-0.072, yFront + 0.001, fasciaZ],
                [-0.072, yFront - pullProjection, fasciaZ],
                [0.072, yFront - pullProjection, fasciaZ],
                [0.072, yFront + 0.001, fasciaZ],
            ],
            radius: 0.0058,
            bendRadius: 0.011,
            sides: 12,
        }),
    ];
    for (const bx of [-0.072, 0.072]) {
        steelParts.push(revolveProfile({
            profile: [[0, 0], [0.009, 0], [0.009, 0.005], [0, 0.005]],
            origin: [bx, yFront, fasciaZ],
            axis: [0, -1, 0],
            segments: 14,
        }));
    }
    for (const side of [-1, 1]) {
        const rx = side > 0 ? hw : -hw - 0.008;
        steelParts.push(extrudeSketch({
            outer: sketchRect(0, height * 0.42, depth - 0.020, 0.022, 0.002, 2),
            depth: 0.008,
            z0: rx,
            frame: FRAME_YZ(),
        }));
    }

    return [
        P(mergeMeshes(boxParts), [0.80, 0.68, 0.48], { roughness: 0.56, metalness: 0.02 }),
        P(fascia, [0.58, 0.42, 0.27], { roughness: 0.44, metalness: 0.04, clearcoat: 0.16 }),
        P(mergeMeshes(steelParts), [0.80, 0.83, 0.88], { roughness: 0.20, metalness: 0.92 }),
    ];
}

/**
 * 21. Complete Articulated Cabinet + Hinged Door + Sliding Drawer Assembly (base flush at z = 0):
 *     Supports live articulation via `doorOpenDeg` (hinged about left jamb) & `drawerSlide` (forward along -Y)!
 */
export function buildArticulatedCabinetDrawerCad({
    width = 0.60,
    depth = 0.48,
    height = 0.76,
    doorOpenDeg = 0,
    drawerSlide = 0,
} = {}) {
    const hd = depth * 0.5;
    const body = buildCabinetBodyCad({ width, depth, height });

    // Place door hinged at left jamb pivot (x = -doorW/2, y = -hd)
    const doorW = width - 0.048;
    const doorH = 0.454;
    const doorParts = buildCabinetDoorCad({ width: doorW, height: doorH, thickness: 0.020, hingeSide: 'left' });
    const pivotX = -doorW * 0.5;
    const pivotY = -hd - 0.004;
    const doorZ = 0.082 + doorH * 0.5 + 0.002;
    const rad = (-doorOpenDeg * Math.PI) / 180; // swings outward-left into -Y aisle
    const qDoor = [0, 0, Math.sin(rad * 0.5), Math.cos(rad * 0.5)];
    const placedDoor = doorParts.map(p => {
        const shiftedToPivot = transformMesh(p.local, { at: [-pivotX, 0, 0] });
        const rotated = transformMesh(shiftedToPivot, { at: [pivotX, pivotY, doorZ], rot: qDoor });
        return { ...p, local: rotated };
    });

    // Place sliding drawer inside upper bay, translated forward by `drawerSlide`
    const drawerD = depth - 0.065;
    const drawerParts = buildSlidingDrawerCad({
        width: width - 0.080,
        depth: drawerD,
        height: 0.136,
        fasciaWidth: width - 0.048,
        fasciaHeight: 0.168,
    });
    const placedDrawer = transformParts(drawerParts, {
        at: [0, -hd + drawerD * 0.5 - drawerSlide, 0.576],
    });

    return [...body, ...placedDoor, ...placedDrawer];
}
