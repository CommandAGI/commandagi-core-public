/**
 * The numeric kernels of the simulation format (world/sim.js): 2-D grids and ODE steppers, on plain typed arrays.
 * Pure and allocation-free per step, so the same code runs in the engine's worker, in Node tests and in a benchmark.
 * The kernels compute the stability limit of explicit schemes and never guess it: a grid takes as many sub-steps as its
 * diffusivity, advection, wave speed or light speed needs at its cell size (and refuses a step that would need more
 * than MAX_SUBSTEPS). The fluid is unconditionally stable (semi-Lagrangian advection, implicit diffusion, a pressure
 * projection). The potential is a steady field that the kernel relaxes a fixed number of sweeps per step, warm-started.
 *
 *   diffusion            du/dt = D lap u - decay u (+ upwind advection by a constant velocity) + sources
 *   reaction-diffusion   Gray-Scott
 *   wave                 d2u/dt2 = c^2 lap u - damping du/dt; an open boundary absorbs (Mur, first order)
 *   fluid                incompressible Navier-Stokes (Stam's stable fluids) carrying a dye; buoyancy, vorticity
 *                        confinement, solid obstacles, inflow sources with a velocity
 *   em                   Maxwell's equations in 2-D, TMz (Ez, Hx, Hy) on a Yee grid (FDTD); relative permittivity and
 *                        conductivity per region, perfect conductors, soft sources with a waveform, Mur open boundary
 *   potential            -div(k grad phi) + loss (phi - ambient) = f with fixed-potential electrodes: electrostatics
 *                        (k = eps0 eps_r), steady current (k = sigma) or a plate's steady heat (k = conductivity x
 *                        thickness, loss = the faces' heat transfer), by preconditioned conjugate gradients
 */
export const EPS0 = 8.8541878128e-12, MU0 = 1.25663706212e-6, C0 = 299792458;
/** The most sub-steps one engine step may take on one grid: more means the grid's time_scale or cell is wrong for it. */
export const MAX_SUBSTEPS = 100000;
/** Discrete Laplacian sum (neighbours minus 4 u), boundary by `bc` ('fixed' value bv, 'insulated'/'open' mirror, 'periodic'). */
export function laplacian(u, out, nx, ny, bc, bv) {
    for (let j = 1; j < ny - 1; j++) {
        let k = j * nx + 1;
        for (let i = 1; i < nx - 1; i++, k++)
            out[k] = u[k - 1] + u[k + 1] + u[k - nx] + u[k + nx] - 4 * u[k];
    }
    const at = (i, j) => {
        if (i < 0 || i >= nx || j < 0 || j >= ny) {
            if (bc === 'periodic')
                return u[((j + ny) % ny) * nx + (i + nx) % nx];
            if (bc === 'insulated' || bc === 'open')
                return u[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
            return bv;
        }
        return u[j * nx + i];
    };
    const edge = (i, j) => { out[j * nx + i] = at(i - 1, j) + at(i + 1, j) + at(i, j - 1) + at(i, j + 1) - 4 * u[j * nx + i]; };
    for (let i = 0; i < nx; i++) {
        edge(i, 0);
        edge(i, ny - 1);
    }
    for (let j = 1; j < ny - 1; j++) {
        edge(0, j);
        edge(nx - 1, j);
    }
}
/** Every cell index inside a region ({ at: [i, j], r } disc or { rect: [i0, j0, i1, j1] }), clipped to the grid. */
export function regionCells(region, nx, ny) {
    const out = [];
    if (region.rect) {
        const [a, b, c, d] = region.rect, i0 = Math.max(0, Math.min(a, c)), i1 = Math.min(nx - 1, Math.max(a, c)), j0 = Math.max(0, Math.min(b, d)), j1 = Math.min(ny - 1, Math.max(b, d));
        for (let j = j0; j <= j1; j++)
            for (let i = i0; i <= i1; i++)
                out.push(j * nx + i);
        return out;
    }
    const [ci, cj] = region.at, r = region.r ?? 0.5, r2 = r * r;
    for (let j = Math.max(0, Math.floor(cj - r)); j <= Math.min(ny - 1, Math.ceil(cj + r)); j++)
        for (let i = Math.max(0, Math.floor(ci - r)); i <= Math.min(nx - 1, Math.ceil(ci + r)); i++)
            if ((i - ci) ** 2 + (j - cj) ** 2 <= r2 || (i === Math.round(ci) && j === Math.round(cj)))
                out.push(j * nx + i);
    return out;
}
/** A source's time signal at grid time t (seconds): its waveform (sine, gaussian pulse, Ricker wavelet, step) times its amplitude. */
export function waveform(src, t) {
    const a = src.amplitude ?? 1, f = src.frequency ?? 1;
    switch (src.waveform) {
        case 'sine': return a * Math.sin(2 * Math.PI * f * t);
        case 'gaussian': {
            const tau = 1 / (Math.PI * f), x = (t - 4 * tau) / tau;
            return a * Math.exp(-x * x);
        }
        case 'ricker': {
            const x = Math.PI * f * (t - 1.5 / f), x2 = x * x;
            return a * (1 - 2 * x2) * Math.exp(-x2);
        }
        case 'step': return t >= 0 ? a : 0;
        default: return a;
    }
}
/**
 * A grid at rest from its spec (values already resolved). `init.value` fills it; `init.blobs` add discs
 * ({ at: [i, j], r, value }) — for reaction-diffusion the blob sets v (and takes u down), the seed of a pattern; for a
 * fluid it sets the dye.
 */
export function createGrid(spec) {
    const [nx, ny] = spec.size, n = nx * ny, kind = spec.kind;
    const g = { spec, nx, ny, n, kind, t: 0, u: new Float64Array(n), v: null, tmp: new Float64Array(n), tmp2: null };
    if (kind === 'wave' || kind === 'reaction-diffusion')
        g.v = new Float64Array(n);
    if (kind === 'reaction-diffusion')
        g.tmp2 = new Float64Array(n);
    if (kind === 'wave' && spec.boundary === 'open')
        g.edgeOld = new Float64Array(4 * (nx + ny));
    if (kind === 'diffusion' && spec.materials?.some(m => m.diffusivity !== undefined || m.solid)) {
        g.dmap = new Float64Array(n).fill(spec.diffusivity);
        g.solid = new Uint8Array(n);
        for (const m of spec.materials)
            for (const k of regionCells(m, nx, ny)) {
                if (m.diffusivity !== undefined)
                    g.dmap[k] = m.diffusivity;
                if (m.solid)
                    g.solid[k] = 1;
            }
        g.dmax = g.dmap.reduce((a, v) => Math.max(a, v), -Infinity);
    }
    if (kind === 'fluid')
        initFluid(g);
    if (kind === 'em')
        initEm(g);
    if (kind === 'potential')
        initPotential(g);
    reset(g);
    return g;
}
export function reset(g) {
    const { spec, nx, ny } = g;
    g.t = 0;
    g.u.fill(kindDefault(g));
    g.v?.fill(0);
    g.edgeOld?.fill(0);
    if (g.kind === 'fluid') {
        for (const a of [g.vx, g.vy, g.vx0, g.vy0, g.p, g.d0, g.du])
            a.fill(0);
    }
    if (g.kind === 'em') {
        g.hx.fill(0);
        g.hy.fill(0);
        g.edgeOld.fill(0);
    }
    if (g.kind === 'potential')
        g.u.fill(spec.boundary_value ?? spec.ambient ?? 0);
    for (const b of spec.init?.blobs ?? [])
        for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++)
                if ((i - b.at[0]) ** 2 + (j - b.at[1]) ** 2 <= b.r * b.r) {
                    const k = j * nx + i;
                    if (g.kind === 'reaction-diffusion') {
                        g.u[k] = 0.5;
                        g.v[k] = b.value ?? 1;
                    }
                    else
                        g.u[k] = b.value ?? 1;
                }
    if (g.kind === 'fluid') {
        g.dye.fill(0);
        g.vxOut.fill(0);
        g.vyOut.fill(0);
        for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++) {
                const k = (j + 1) * g.W + i + 1;
                if (g.solid[k])
                    g.u[j * nx + i] = 0;
                g.dye[k] = g.u[j * nx + i];
            }
    }
    return g;
}
const kindDefault = g => g.kind === 'reaction-diffusion' ? 1 : (g.spec.init?.value ?? 0);
/** The largest explicit time step this grid is stable at (seconds of grid time); Infinity for an unconditionally stable one. */
export function stableDt(spec, g) {
    const dx2 = spec.cell * spec.cell;
    if (spec.kind === 'diffusion') {
        const d = Math.max(g?.dmax ?? spec.diffusivity, 1e-30), adv = spec.velocity ? Math.abs(spec.velocity[0]) + Math.abs(spec.velocity[1]) : 0;
        return 0.9 / (4 * d / dx2 + adv / spec.cell);
    }
    if (spec.kind === 'reaction-diffusion')
        return 0.9 * dx2 / (4 * Math.max(spec.du, spec.dv, 1e-30));
    if (spec.kind === 'wave')
        return 0.9 * spec.cell / (Math.max(spec.speed, 1e-30) * Math.SQRT2);
    if (spec.kind === 'em')
        return 0.99 * spec.cell / (C0 * Math.SQRT2 * Math.sqrt(1 / Math.max(1, g?.epsMin ?? minEps(spec))));
    return Infinity;
}
const minEps = spec => Math.min(spec.permittivity ?? 1, ...(spec.materials ?? []).map(m => m.permittivity ?? Infinity));
/** Sub-steps one engine step of `dt` seconds takes on this grid. Throws when that is more than MAX_SUBSTEPS. */
export function stepsFor(spec, dt, g) {
    const total = dt * (spec.time_scale ?? 1), limit = stableDt(spec, g);
    const sub = limit === Infinity ? 1 : Math.max(1, Math.ceil(total / limit));
    if (sub > MAX_SUBSTEPS)
        throw Error(`grid ${spec.id}: one step of ${dt} s would need ${sub} sub-steps (at most ${MAX_SUBSTEPS}): lower time_scale or coarsen the cell`);
    return sub;
}
/**
 * Advance by `dt` seconds of simulation time (the grid's own time is `dt * time_scale`), in as many stable sub-steps as
 * needed. `rates`: each source's rate this step (the equation's value); `potentials`: each electrode's potential.
 */
export function stepGrid(g, dt, rates = [], potentials = []) {
    const { spec } = g, total = dt * (spec.time_scale ?? 1), sub = stepsFor(spec, dt, g), h = total / sub;
    if (g.kind === 'fluid') {
        stepFluid(g, total, rates);
        g.t += total;
        return 1;
    }
    if (g.kind === 'potential') {
        stepPotential(g, rates, potentials);
        g.t += total;
        return 1;
    }
    for (let s = 0; s < sub; s++) {
        if (g.kind === 'diffusion')
            stepDiffusion(g, h, rates);
        else if (g.kind === 'reaction-diffusion')
            stepGrayScott(g, h);
        else if (g.kind === 'wave')
            stepWave(g, h, rates);
        else
            stepEm(g, h, rates);
        g.t += h;
    }
    return sub;
}
function stepDiffusion(g, h, rates) {
    const { spec, nx, ny, u, tmp } = g, bc = spec.boundary ?? 'insulated', bv = spec.boundary_value ?? 0, inv = 1 / (spec.cell * spec.cell);
    laplacian(u, tmp, nx, ny, bc, bv);
    const d = (spec.decay ?? 0) * h;
    if (g.dmap) {
        for (let k = 0; k < g.n; k++)
            if (!g.solid[k])
                u[k] += g.dmap[k] * inv * h * tmp[k] - d * u[k];
    }
    else {
        const a = spec.diffusivity * inv * h;
        for (let k = 0; k < g.n; k++)
            u[k] += a * tmp[k] - d * u[k];
    }
    if (spec.velocity)
        advectUpwind(g, spec.velocity[0], spec.velocity[1], h);
    (spec.sources ?? []).forEach((src, q) => { const r = (rates[q] ?? src.rate) * h; if (src.r) {
        const cells = sourceCells(g, q, src);
        for (const k of cells)
            u[k] += r / cells.length;
    }
    else
        u[src.at[1] * nx + src.at[0]] += r; });
}
/** First-order upwind advection of u by a constant velocity (m/s); boundaries as the grid's own (periodic wraps, else inflow of 0 … held at the edge). */
function advectUpwind(g, vx, vy, h) {
    const { nx, ny, u, tmp, spec } = g, cx = vx * h / spec.cell, cy = vy * h / spec.cell, per = spec.boundary === 'periodic', bv = spec.boundary === 'fixed' ? (spec.boundary_value ?? 0) : null;
    tmp.set(u);
    const at = (i, j) => {
        if (i < 0 || i >= nx || j < 0 || j >= ny) {
            if (per)
                return tmp[((j + ny) % ny) * nx + (i + nx) % nx];
            if (bv !== null)
                return bv;
            return tmp[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
        }
        return tmp[j * nx + i];
    };
    for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
            const k = j * nx + i, c = tmp[k];
            const dx = cx > 0 ? c - at(i - 1, j) : at(i + 1, j) - c, dy = cy > 0 ? c - at(i, j - 1) : at(i, j + 1) - c;
            u[k] = c - cx * dx - cy * dy;
        }
}
function stepGrayScott(g, h) {
    const { spec, nx, ny, u, v, tmp } = g, bc = spec.boundary ?? 'insulated', bv = spec.boundary_value ?? 0, inv = 1 / (spec.cell * spec.cell);
    laplacian(u, tmp, nx, ny, bc, bv);
    laplacian(v, g.tmp2, nx, ny, bc, bv);
    const au = spec.du * inv * h, av = spec.dv * inv * h, f = spec.feed * h, kf = (spec.feed + spec.kill) * h;
    for (let k = 0; k < g.n; k++) {
        const uu = u[k], vv = v[k], r = uu * vv * vv * h;
        u[k] = uu + au * tmp[k] - r + f * (1 - uu);
        v[k] = vv + av * g.tmp2[k] + r - kf * vv;
    }
}
function stepWave(g, h, rates) {
    const { spec, nx, ny, u, v, tmp } = g, bc = spec.boundary ?? 'insulated', bv = spec.boundary_value ?? 0, inv = 1 / (spec.cell * spec.cell), open = bc === 'open';
    if (open)
        saveEdges(g, u, 1);
    laplacian(u, tmp, nx, ny, bc, bv);
    const c2 = spec.speed * spec.speed * inv * h, damp = 1 - (spec.damping ?? 0) * h;
    for (let k = 0; k < g.n; k++) {
        v[k] = (v[k] + c2 * tmp[k]) * damp;
        u[k] += v[k] * h;
    }
    (spec.sources ?? []).forEach((src, q) => {
        const rate = (rates[q] ?? src.rate ?? 1);
        if (src.waveform) {
            // A driven point: its displacement follows the waveform (a hard source), scaled by the rate's envelope.
            const val = rate * waveform(src, g.t + h);
            for (const k of sourceCells(g, q, src)) {
                u[k] = val;
                v[k] = 0;
            }
        }
        else
            v[src.at[1] * nx + src.at[0]] += rate * h;
    });
    if (open)
        murEdges(g, u, spec.speed * h / spec.cell);
}
/** The row/column next to each edge, before a step (Mur's boundary reads the neighbour's old value). */
function saveEdges(g, f, _) {
    const { nx, ny } = g, o = g.edgeOld;
    let q = 0;
    for (let i = 0; i < nx; i++) {
        o[q++] = f[i];
        o[q++] = f[nx + i];
    }
    for (let i = 0; i < nx; i++) {
        o[q++] = f[(ny - 1) * nx + i];
        o[q++] = f[(ny - 2) * nx + i];
    }
    for (let j = 0; j < ny; j++) {
        o[q++] = f[j * nx];
        o[q++] = f[j * nx + 1];
    }
    for (let j = 0; j < ny; j++) {
        o[q++] = f[j * nx + nx - 1];
        o[q++] = f[j * nx + nx - 2];
    }
}
/** Mur's first-order absorbing boundary: the edge value follows the outgoing wave from its neighbour (courant = c h / dx). */
function murEdges(g, f, courant) {
    const { nx, ny } = g, o = g.edgeOld, m = (courant - 1) / (courant + 1);
    let q = 0;
    for (let i = 0; i < nx; i++, q += 2)
        f[i] = o[q + 1] + m * (f[nx + i] - o[q]);
    for (let i = 0; i < nx; i++, q += 2)
        f[(ny - 1) * nx + i] = o[q + 1] + m * (f[(ny - 2) * nx + i] - o[q]);
    for (let j = 0; j < ny; j++, q += 2)
        f[j * nx] = o[q + 1] + m * (f[j * nx + 1] - o[q]);
    for (let j = 0; j < ny; j++, q += 2)
        f[j * nx + nx - 1] = o[q + 1] + m * (f[j * nx + nx - 2] - o[q]);
}
const sourceCells = (g, q, src) => (g.sourceCells ??= [])[q] ??= src.r ? regionCells({ at: src.at, r: src.r }, g.nx, g.ny) : [src.at[1] * g.nx + src.at[0]];
// ---- fluid: stable fluids (Stam 1999) on a grid with one ghost cell each side ------------------------------------------
function initFluid(g) {
    const { nx, ny, spec } = g, N = (nx + 2) * (ny + 2);
    g.W = nx + 2;
    for (const k of ['vx', 'vy', 'vx0', 'vy0', 'p', 'div', 'd0', 'du'])
        g[k] = new Float64Array(N);
    g.solid = new Uint8Array(N);
    for (const m of spec.materials ?? [])
        if (m.solid)
            for (const k of regionCells(m, nx, ny))
                g.solid[(Math.floor(k / nx) + 1) * g.W + (k % nx) + 1] = 1;
    g.anySolid = g.solid.some(x => x);
    g.dye = new Float64Array(N);
    // The recorded fields are the interior: u is the dye (what equations read), then vx, vy.
    g.vxOut = new Float64Array(g.n);
    g.vyOut = new Float64Array(g.n);
}
/** Ghost cells for field `f` of type b (0 a scalar, 1 x-velocity, 2 y-velocity, 3 pressure). */
function fluidBoundary(g, b, f) {
    const { nx, ny, W } = g, bc = g.spec.boundary ?? 'fixed', I = (i, j) => j * W + i;
    const per = bc === 'periodic', open = bc === 'open';
    for (let j = 1; j <= ny; j++) {
        if (per) {
            f[I(0, j)] = f[I(nx, j)];
            f[I(nx + 1, j)] = f[I(1, j)];
        }
        else {
            const s = b === 1 ? (bc === 'fixed' || bc === 'insulated' ? -1 : 1) : b === 2 ? (bc === 'fixed' ? -1 : 1) : b === 3 && open ? -1 : 1;
            f[I(0, j)] = s * f[I(1, j)];
            f[I(nx + 1, j)] = s * f[I(nx, j)];
        }
    }
    for (let i = 1; i <= nx; i++) {
        if (per) {
            f[I(i, 0)] = f[I(i, ny)];
            f[I(i, ny + 1)] = f[I(i, 1)];
        }
        else {
            const s = b === 2 ? (bc === 'fixed' || bc === 'insulated' ? -1 : 1) : b === 1 ? (bc === 'fixed' ? -1 : 1) : b === 3 && open ? -1 : 1;
            f[I(i, 0)] = s * f[I(i, 1)];
            f[I(i, ny + 1)] = s * f[I(i, ny)];
        }
    }
    f[I(0, 0)] = 0.5 * (f[I(1, 0)] + f[I(0, 1)]);
    f[I(0, ny + 1)] = 0.5 * (f[I(1, ny + 1)] + f[I(0, ny)]);
    f[I(nx + 1, 0)] = 0.5 * (f[I(nx, 0)] + f[I(nx + 1, 1)]);
    f[I(nx + 1, ny + 1)] = 0.5 * (f[I(nx, ny + 1)] + f[I(nx + 1, ny)]);
    if (g.anySolid && b !== 3 && b !== 0)
        for (let k = 0; k < f.length; k++)
            if (g.solid[k])
                f[k] = 0;
}
/** Implicit diffusion (I - a lap) x = x0 by Gauss-Seidel sweeps; a = coefficient h / dx^2. */
function fluidDiffuse(g, b, x, x0, a, iters) {
    const { nx, ny, W } = g, c = 1 + 4 * a;
    x.set(x0);
    for (let it = 0; it < iters; it++) {
        for (let j = 1; j <= ny; j++)
            for (let i = 1, k = j * W + 1; i <= nx; i++, k++)
                x[k] = (x0[k] + a * (x[k - 1] + x[k + 1] + x[k - W] + x[k + W])) / c;
        fluidBoundary(g, b, x);
    }
}
/** Semi-Lagrangian advection of d0 into d by the velocity (vx, vy), bilinear; hc = h / dx (cells per m/s). */
function fluidAdvect(g, b, d, d0, vx, vy, hc) {
    const { nx, ny, W } = g, per = (g.spec.boundary ?? 'fixed') === 'periodic';
    for (let j = 1; j <= ny; j++)
        for (let i = 1, k = j * W + 1; i <= nx; i++, k++) {
            if (g.solid[k]) {
                d[k] = 0;
                continue;
            }
            let x = i - hc * vx[k], y = j - hc * vy[k];
            if (per) {
                x = ((x - 0.5) % nx + nx) % nx + 0.5;
                y = ((y - 0.5) % ny + ny) % ny + 0.5;
            }
            else {
                x = x < 0.5 ? 0.5 : x > nx + 0.5 ? nx + 0.5 : x;
                y = y < 0.5 ? 0.5 : y > ny + 0.5 ? ny + 0.5 : y;
            }
            const i0 = Math.floor(x), j0 = Math.floor(y), s1 = x - i0, t1 = y - j0, s0 = 1 - s1, t0 = 1 - t1, a = j0 * W + i0;
            d[k] = s0 * (t0 * d0[a] + t1 * d0[a + W]) + s1 * (t0 * d0[a + 1] + t1 * d0[a + W + 1]);
        }
    fluidBoundary(g, b, d);
}
/** Over-relaxation of the pressure sweeps (Gauss-Seidel at 1). */
const SOR = 1.7;
/** Make (vx, vy) divergence-free: solve lap p = div by successive over-relaxation, subtract grad p. Solid neighbours are walls (no flux). */
function fluidProject(g, vx, vy, iters) {
    const { nx, ny, W, p, div, solid } = g;
    for (let j = 1; j <= ny; j++)
        for (let i = 1, k = j * W + 1; i <= nx; i++, k++) {
            div[k] = solid[k] ? 0 : -0.5 * (vx[k + 1] - vx[k - 1] + vy[k + W] - vy[k - W]);
            p[k] = 0;
        }
    fluidBoundary(g, 0, div);
    fluidBoundary(g, 3, p);
    for (let it = 0; it < iters; it++) {
        for (let j = 1; j <= ny; j++)
            for (let i = 1, k = j * W + 1; i <= nx; i++, k++) {
                if (solid[k])
                    continue;
                if (g.anySolid) {
                    // A solid neighbour is a wall: no flux through it (its term drops out).
                    const a = solid[k - 1] ? 0 : 1, b = solid[k + 1] ? 0 : 1, c = solid[k - W] ? 0 : 1, d = solid[k + W] ? 0 : 1, n = a + b + c + d;
                    const s = a * p[k - 1] + b * p[k + 1] + c * p[k - W] + d * p[k + W];
                    p[k] += n ? SOR * ((div[k] + s) / n - p[k]) : -p[k];
                }
                else
                    p[k] += SOR * ((div[k] + p[k - 1] + p[k + 1] + p[k - W] + p[k + W]) / 4 - p[k]);
            }
        fluidBoundary(g, 3, p);
    }
    for (let j = 1; j <= ny; j++)
        for (let i = 1, k = j * W + 1; i <= nx; i++, k++) {
            if (solid[k])
                continue;
            const pl = solid[k - 1] ? p[k] : p[k - 1], pr = solid[k + 1] ? p[k] : p[k + 1], pd = solid[k - W] ? p[k] : p[k - W], pu = solid[k + W] ? p[k] : p[k + W];
            vx[k] -= 0.5 * (pr - pl);
            vy[k] -= 0.5 * (pu - pd);
        }
    fluidBoundary(g, 1, vx);
    fluidBoundary(g, 2, vy);
}
/** The largest divergence of the fluid's velocity (per second), for a test. */
export function fluidDivergence(g) {
    const { nx, ny, W, vx, vy, solid } = g, dx = g.spec.cell;
    let worst = 0;
    for (let j = 1; j <= ny; j++)
        for (let i = 1, k = j * W + 1; i <= nx; i++, k++)
            if (!solid[k])
                worst = Math.max(worst, Math.abs((vx[k + 1] - vx[k - 1] + vy[k + W] - vy[k - W]) / (2 * dx)));
    return worst;
}
function stepFluid(g, h, rates) {
    const { spec, nx, ny, W, vx, vy, vx0, vy0, dye, d0 } = g, dx = spec.cell, hc = h / dx, iters = spec.iterations ?? 30;
    // Sources: dye added at its rate; an inflow sets the velocity inside its disc.
    (spec.sources ?? []).forEach((src, q) => {
        const cells = sourceCells(g, q, src), r = (rates[q] ?? src.rate) * h / cells.length;
        for (const c of cells) {
            const k = (Math.floor(c / nx) + 1) * W + (c % nx) + 1;
            if (g.solid[k])
                continue;
            dye[k] += r;
            if (src.velocity) {
                vx[k] = src.velocity[0];
                vy[k] = src.velocity[1];
            }
        }
    });
    // Buoyancy (up is +y in the grid) and vorticity confinement.
    const buoy = spec.buoyancy ?? 0;
    if (buoy)
        for (let k = 0; k < vy.length; k++)
            vy[k] += buoy * dye[k] * h;
    const eps = spec.vorticity ?? 0;
    if (eps) {
        const w = g.du;
        for (let j = 1; j <= ny; j++)
            for (let i = 1, k = j * W + 1; i <= nx; i++, k++)
                w[k] = ((vy[k + 1] - vy[k - 1]) - (vx[k + W] - vx[k - W])) / (2 * dx);
        for (let j = 2; j < ny; j++)
            for (let i = 2, k = j * W + 2; i < nx; i++, k++) {
                const gx = (Math.abs(w[k + 1]) - Math.abs(w[k - 1])) / (2 * dx), gy = (Math.abs(w[k + W]) - Math.abs(w[k - W])) / (2 * dx), len = Math.hypot(gx, gy) + 1e-12;
                vx[k] += h * eps * dx * (gy / len) * w[k];
                vy[k] -= h * eps * dx * (gx / len) * w[k];
            }
    }
    fluidBoundary(g, 1, vx);
    fluidBoundary(g, 2, vy);
    // Viscosity (implicit), project, advect velocity by itself, project again.
    const a = spec.viscosity * h / (dx * dx);
    if (a > 0) {
        vx0.set(vx);
        vy0.set(vy);
        fluidDiffuse(g, 1, vx, vx0, a, 20);
        fluidDiffuse(g, 2, vy, vy0, a, 20);
    }
    fluidProject(g, vx, vy, iters);
    vx0.set(vx);
    vy0.set(vy);
    fluidAdvect(g, 1, vx, vx0, vx0, vy0, hc);
    fluidAdvect(g, 2, vy, vy0, vx0, vy0, hc);
    fluidProject(g, vx, vy, iters);
    // The dye: diffuse, advect, decay.
    const ad = (spec.diffusivity ?? 0) * h / (dx * dx);
    if (ad > 0) {
        d0.set(dye);
        fluidDiffuse(g, 0, dye, d0, ad, 20);
    }
    d0.set(dye);
    fluidAdvect(g, 0, dye, d0, vx, vy, hc);
    const decay = Math.max(0, 1 - (spec.decay ?? 0) * h);
    for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
            const k = (j + 1) * W + i + 1, o = j * nx + i;
            if (decay !== 1)
                dye[k] *= decay;
            g.u[o] = dye[k];
            g.vxOut[o] = vx[k];
            g.vyOut[o] = vy[k];
        }
}
/** The fluid's velocity at a cell (interior index), for a viewer's arrows: [vx, vy] m/s. */
export const fluidVelocity = (g, i, j) => [g.vx[(j + 1) * g.W + i + 1], g.vy[(j + 1) * g.W + i + 1]];
// ---- electromagnetics: 2-D FDTD, TMz ---------------------------------------------------------------------------------
function initEm(g) {
    const { nx, ny, n, spec } = g;
    g.hx = new Float64Array(n);
    g.hy = new Float64Array(n);
    g.ca = new Float64Array(n);
    g.cb = new Float64Array(n);
    g.pec = new Uint8Array(n);
    const epsR = new Float64Array(n).fill(spec.permittivity ?? 1), sig = new Float64Array(n).fill(spec.conductivity ?? 0);
    for (const m of spec.materials ?? [])
        for (const k of regionCells(m, nx, ny)) {
            if (m.permittivity !== undefined)
                epsR[k] = m.permittivity;
            if (m.conductivity !== undefined)
                sig[k] = m.conductivity;
            if (m.solid)
                g.pec[k] = 1;
        }
    g.epsR = epsR;
    g.sig = sig;
    g.epsMin = Math.max(1e-9, epsR.reduce((a, v) => Math.min(a, v), Infinity));
    g.edgeOld = new Float64Array(4 * (nx + ny));
    g.coeffH = -1;
}
function emCoefficients(g, h) {
    if (g.coeffH === h)
        return;
    g.coeffH = h;
    for (let k = 0; k < g.n; k++) {
        const eps = EPS0 * g.epsR[k], l = g.sig[k] * h / (2 * eps);
        g.ca[k] = (1 - l) / (1 + l);
        g.cb[k] = (h / eps) / (1 + l) / g.spec.cell;
    }
}
function stepEm(g, h, rates) {
    const { nx, ny, u: ez, hx, hy, spec, ca, cb, pec } = g, bc = spec.boundary ?? 'open', ch = h / (MU0 * spec.cell);
    emCoefficients(g, h);
    // H from the curl of E.
    for (let j = 0; j < ny; j++) {
        const row = j * nx, up = j < ny - 1 ? nx : bc === 'periodic' ? -(ny - 1) * nx : 0;
        for (let i = 0; i < nx; i++) {
            const k = row + i, right = i < nx - 1 ? 1 : bc === 'periodic' ? -(nx - 1) : 0;
            hx[k] -= ch * (ez[k + up] - ez[k]);
            hy[k] += ch * (ez[k + right] - ez[k]);
        }
    }
    const open = bc === 'open';
    if (open)
        saveEdges(g, ez, 1);
    // E from the curl of H.
    for (let j = 0; j < ny; j++) {
        const row = j * nx, down = j > 0 ? -nx : bc === 'periodic' ? (ny - 1) * nx : 0;
        for (let i = 0; i < nx; i++) {
            const k = row + i, left = i > 0 ? -1 : bc === 'periodic' ? nx - 1 : 0;
            const curl = (hy[k] - (left || i > 0 ? hy[k + left] : 0)) - (hx[k] - (down || j > 0 ? hx[k + down] : 0));
            ez[k] = ca[k] * ez[k] + cb[k] * curl;
        }
    }
    (spec.sources ?? []).forEach((src, q) => {
        const val = (rates[q] ?? src.rate ?? 1) * waveform(src, g.t + h);
        for (const k of sourceCells(g, q, src))
            ez[k] += val;
    });
    if (open)
        murEdges(g, ez, C0 * h / spec.cell);
    else if (bc === 'fixed') {
        for (let i = 0; i < nx; i++) {
            ez[i] = 0;
            ez[(ny - 1) * nx + i] = 0;
        }
        for (let j = 0; j < ny; j++) {
            ez[j * nx] = 0;
            ez[j * nx + nx - 1] = 0;
        }
    }
    else if (bc === 'insulated') {
        for (let i = 0; i < nx; i++) {
            ez[i] = ez[nx + i];
            ez[(ny - 1) * nx + i] = ez[(ny - 2) * nx + i];
        }
        for (let j = 0; j < ny; j++) {
            ez[j * nx] = ez[j * nx + 1];
            ez[j * nx + nx - 1] = ez[j * nx + nx - 2];
        }
    }
    for (let k = 0; k < g.n; k++)
        if (pec[k])
            ez[k] = 0;
}
/** Electromagnetic energy in the grid per metre of depth (J/m): the sum of eps E^2 / 2 + mu H^2 / 2 over cells. */
export function emEnergy(g) {
    let e = 0;
    const a = g.spec.cell * g.spec.cell;
    for (let k = 0; k < g.n; k++)
        e += 0.5 * EPS0 * g.epsR[k] * g.u[k] * g.u[k] + 0.5 * MU0 * (g.hx[k] * g.hx[k] + g.hy[k] * g.hy[k]);
    return e * a;
}
// ---- potential: -div(k grad phi) = f, red-black SOR ------------------------------------------------------------------
function initPotential(g) {
    const { nx, ny, n, spec } = g, electro = spec.permittivity !== undefined && spec.conductivity === undefined;
    g.electro = electro;
    const base = electro ? EPS0 * spec.permittivity : (spec.conductivity ?? 1);
    g.k = spec.cell_conductivity ? Float64Array.from(spec.cell_conductivity) : new Float64Array(n).fill(base);
    for (const m of spec.materials ?? []) {
        const v = electro ? (m.permittivity !== undefined ? EPS0 * m.permittivity : undefined) : m.conductivity;
        if (v !== undefined)
            for (const c of regionCells(m, nx, ny))
                g.k[c] = v;
    }
    g.fixed = new Uint8Array(n);
    g.electrodeCells = (spec.electrodes ?? []).map(el => regionCells(el, nx, ny));
    for (const cells of g.electrodeCells)
        for (const c of cells)
            g.fixed[c] = 1;
    g.f = new Float64Array(n);
    g.lossC = spec.cell_loss ? Float64Array.from(spec.cell_loss, v => v * spec.cell * spec.cell) : new Float64Array(n).fill((spec.loss ?? 0) * spec.cell * spec.cell);
    for (const m of spec.materials ?? [])
        if (m.loss !== undefined)
            for (const c of regionCells(m, nx, ny))
                g.lossC[c] = m.loss * spec.cell * spec.cell;
    // Face coefficients (harmonic means): east and north of each cell.
    g.ke = new Float64Array(n);
    g.kn = new Float64Array(n);
    const hm = (a, b) => a + b > 0 ? 2 * a * b / (a + b) : 0;
    for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
            const k = j * nx + i;
            g.ke[k] = i < nx - 1 ? hm(g.k[k], g.k[k + 1]) : spec.boundary === 'periodic' ? hm(g.k[k], g.k[j * nx]) : 0;
            g.kn[k] = j < ny - 1 ? hm(g.k[k], g.k[k + nx]) : spec.boundary === 'periodic' ? hm(g.k[k], g.k[i]) : 0;
        }
    g.residual = 0;
}
function stepPotential(g, rates, potentials) {
    const { nx, ny, n, u: phi, spec, ke, kn, fixed, f } = g, bc = spec.boundary ?? 'insulated', bv = spec.boundary_value ?? 0, dx2 = spec.cell * spec.cell, iters = spec.iterations ?? 200, per = bc === 'periodic', dir = bc === 'fixed';
    g.electrodeCells.forEach((cells, e) => { const v = potentials[e] ?? spec.electrodes[e].potential; for (const c of cells)
        phi[c] = v; });
    f.fill(0);
    if (spec.cell_source)
        for (let k = 0; k < n; k++)
            f[k] = spec.cell_source[k] * dx2;
    (spec.sources ?? []).forEach((src, q) => { const cells = sourceCells(g, q, src), r = (rates[q] ?? src.rate); for (const c of cells)
        f[c] += r * dx2; });
    // Conjugate gradients (Jacobi-preconditioned) on the symmetric system of the free cells; electrodes and a fixed
    // boundary enter the right-hand side. A loss to an ambient adds loss x cell area to the diagonal.
    const lossC = g.lossC, ambient = spec.ambient ?? 0, { diag, rhs, r, z, p, q: Ap } = g.cg ??= { diag: new Float64Array(n), rhs: new Float64Array(n), r: new Float64Array(n), z: new Float64Array(n), p: new Float64Array(n), q: new Float64Array(n) };
    // Neighbours of cell k: west, east, south, north, with the face coefficient; -1 = outside (boundary).
    const nb = (k, side) => {
        const i = k % nx, j = (k - i) / nx;
        if (side === 0)
            return i > 0 ? [k - 1, ke[k - 1]] : per ? [j * nx + nx - 1, ke[j * nx + nx - 1]] : [-1, dir ? 2 * g.k[k] : 0];
        if (side === 1)
            return i < nx - 1 ? [k + 1, ke[k]] : per ? [j * nx, ke[k]] : [-1, dir ? 2 * g.k[k] : 0];
        if (side === 2)
            return j > 0 ? [k - nx, kn[k - nx]] : per ? [(ny - 1) * nx + i, kn[(ny - 1) * nx + i]] : [-1, dir ? 2 * g.k[k] : 0];
        return j < ny - 1 ? [k + nx, kn[k]] : per ? [i, kn[k]] : [-1, dir ? 2 * g.k[k] : 0];
    };
    // The neighbour lists do not change between steps: build them once.
    const links = g.links ??= (() => { const L = new Int32Array(4 * n), W = new Float64Array(4 * n); for (let k = 0; k < n; k++)
        for (let s = 0; s < 4; s++) {
            const [o, w] = nb(k, s);
            L[4 * k + s] = o;
            W[4 * k + s] = w;
        } return { L, W }; })();
    const { L, W } = links;
    for (let k = 0; k < n; k++) {
        if (fixed[k]) {
            diag[k] = 1;
            rhs[k] = 0;
            continue;
        }
        let d = lossC[k], b = f[k] + lossC[k] * ambient;
        for (let s = 0; s < 4; s++) {
            const o = L[4 * k + s], w = W[4 * k + s];
            d += w;
            if (o < 0)
                b += w * bv;
            else if (fixed[o])
                b += w * phi[o];
        }
        diag[k] = d || 1;
        rhs[k] = b;
    }
    const apply = (x, out) => {
        for (let k = 0; k < n; k++) {
            if (fixed[k]) {
                out[k] = 0;
                continue;
            }
            let v = diag[k] * x[k];
            for (let s = 0; s < 4; s++) {
                const o = L[4 * k + s];
                if (o >= 0 && !fixed[o])
                    v -= W[4 * k + s] * x[o];
            }
            out[k] = v;
        }
    };
    apply(phi, Ap);
    let bnorm = 0, rz = 0;
    for (let k = 0; k < n; k++) {
        r[k] = fixed[k] ? 0 : rhs[k] - Ap[k];
        z[k] = r[k] / diag[k];
        p[k] = z[k];
        rz += r[k] * z[k];
        bnorm += rhs[k] * rhs[k];
    }
    const tol = (spec.tolerance ?? 1e-10) * Math.sqrt(bnorm || 1);
    let it = 0, rn = Math.sqrt(r.reduce((a, x) => a + x * x, 0));
    for (; it < iters && rn > tol; it++) {
        apply(p, Ap);
        let pAp = 0;
        for (let k = 0; k < n; k++)
            pAp += p[k] * Ap[k];
        if (!(pAp > 0))
            break;
        const alpha = rz / pAp;
        let rz2 = 0, r2 = 0;
        for (let k = 0; k < n; k++) {
            phi[k] += alpha * p[k];
            r[k] -= alpha * Ap[k];
            z[k] = r[k] / diag[k];
            rz2 += r[k] * z[k];
            r2 += r[k] * r[k];
        }
        rn = Math.sqrt(r2);
        const beta = rz2 / rz;
        rz = rz2;
        for (let k = 0; k < n; k++)
            p[k] = z[k] + beta * p[k];
    }
    g.sweeps = it;
    g.residual = rn / Math.sqrt(bnorm || 1);
}
/** The field E = -grad phi at a cell (V/m), and the current density sigma E (A/m^2) where the grid is a conductor. */
export function potentialGradient(g, i, j) {
    const { nx, ny, u, spec } = g, at = (a, b) => u[Math.min(ny - 1, Math.max(0, b)) * nx + Math.min(nx - 1, Math.max(0, a))];
    return [-(at(i + 1, j) - at(i - 1, j)) / (2 * spec.cell), -(at(i, j + 1) - at(i, j - 1)) / (2 * spec.cell)];
}
/** min, max, mean of the primary field (what an equation can read as `<grid>.min` …). */
export function gridStats(g, out) {
    let lo = Infinity, hi = -Infinity, sum = 0;
    for (let k = 0; k < g.n; k++) {
        const x = g.u[k];
        if (x < lo)
            lo = x;
        if (x > hi)
            hi = x;
        sum += x;
    }
    out[0] = sum / g.n;
    out[1] = lo;
    out[2] = hi;
    return out;
}
/** The recorded fields of a grid, in the layout's order (gridFields): each a Float64Array of the grid's cells. */
export function gridRecorded(g) {
    return g.kind === 'reaction-diffusion' ? [g.u, g.v] : g.kind === 'fluid' ? [g.u, g.vxOut, g.vyOut] : [g.u];
}
/**
 * One step of an ODE system whose state lives at `vars[slots[i]]` and whose derivatives are `derivs[i](vars)`.
 * `scratch` is 5 arrays of the state's length. RK4 or explicit Euler; the inputs other solvers hold in `vars`
 * are constant across the step.
 */
export function stepOde(slots, derivs, vars, dt, method, scratch) {
    const n = slots.length, [y0, k1, k2, k3, k4] = scratch;
    for (let i = 0; i < n; i++)
        y0[i] = vars[slots[i]];
    const eval_ = out => { for (let i = 0; i < n; i++)
        out[i] = derivs[i](vars); };
    eval_(k1);
    if (method === 'euler') {
        for (let i = 0; i < n; i++)
            vars[slots[i]] = y0[i] + dt * k1[i];
        return;
    }
    for (let i = 0; i < n; i++)
        vars[slots[i]] = y0[i] + dt / 2 * k1[i];
    eval_(k2);
    for (let i = 0; i < n; i++)
        vars[slots[i]] = y0[i] + dt / 2 * k2[i];
    eval_(k3);
    for (let i = 0; i < n; i++)
        vars[slots[i]] = y0[i] + dt * k3[i];
    eval_(k4);
    for (let i = 0; i < n; i++)
        vars[slots[i]] = y0[i] + dt / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
}
