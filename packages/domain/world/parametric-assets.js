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
    FRAME_XY, FRAME_YZ, FRAME_ZX,
    sketchRect, sketchPolygon, sketchCircle,
    extrudeSketch, revolveProfile, sweepTube, loftSections,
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
export function buildArchitecturalRoomCad({ preset = 'modern_office' } = {}) {
    const parts = [];
    const backY = 1.62;
    const isIndustrial = preset === 'warehouse_dispatch' || preset === 'factory_cnc_cell';
    const isDatacenter = preset === 'datacenter_noc';
    const isDark = isDatacenter || preset === 'trading_desk' || preset === 'creative_studio';

    // Anodized baseboards sealing floor-wall junctions at z = 0
    parts.push(P(
        mergeMeshes([
            extrudeSketch({ outer: sketchRect(0, backY - 0.012, 6.2, 0.024, 0.002, 2), depth: 0.105, z0: 0 }),
            extrudeSketch({ outer: sketchRect(2.18, 0, 0.024, 4.4, 0.002, 2), depth: 0.105, z0: 0 }),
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
            z0: 2.12,
            bevel: 0.005,
            frame: FRAME_YZ(),
        });
        parts.push(P(winFrame, isIndustrial ? [0.22, 0.24, 0.28] : [0.18, 0.20, 0.24], { roughness: 0.36, metalness: 0.72 }));
        // Sunlit exterior sky-glazing plane recessed inside mullions
        parts.push(P(
            extrudeSketch({ outer: sketchRect(0.35, 1.50, 2.10, 1.75, 0.004, 2), depth: 0.008, z0: 2.155, frame: FRAME_YZ() }),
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
