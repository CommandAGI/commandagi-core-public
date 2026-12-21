/**
 * The optics kernel of the simulation format (world/sim.js `optics`).
 *
 * Kind `rays`: 2-D sequential ray tracing on an optical bench in the x-y plane (metres). Sources emit fans or parallel
 * beams of rays with a wavelength and a power;
 * rays meet ideal thin lenses (the paraxial thin-lens law in its tangent form: tan out = tan in - h / f, exact for an
 * ideal lens and not a model of any real one), flat mirrors, absorbers, glass polygons and detectors (which absorb,
 * binning the power that lands on them). Glass refracts by Snell's law with Cauchy dispersion n(lambda) = n + B /
 * lambda^2, reflects totally past the critical angle, and at a bare face splits a ray by the Fresnel equations
 * (unpolarized: the mean of the s and p reflectances) into a reflected and a transmitted ray; a `coated` glass's faces
 * reflect nothing below the critical angle (an ideal anti-reflection coating). Inside a glass with `absorption` (1/m) a
 * ray's power falls as exp(-absorption * path) (Beer-Lambert: a participating medium). A branch weaker than 1e-6 of
 * its source ray is dropped. Every number of an element may be an equation, so a lens can
 * move while it runs; the kernel traces the bench again every step. Pure.
 *
 * Kind `rays3d`: 3-D sequential ray tracing (metres, z up) through ideal thin lenses (planes), plane mirrors and
 * absorbers, spheres and axis-aligned boxes of glass, and rectangular detectors. Refraction, Fresnel splitting,
 * dispersion and absorption are the same equations as the 2-D kind; the law is stated in three dimensions. A glass
 * may also be a participating medium: light travels until it scatters on its `mfp` (an exponential free path), leaves
 * in a direction drawn from the Henyey-Greenstein phase function (`g` is the mean cosine) with `albedo` of its power,
 * and keeps going inside the glass. Every random draw comes from the bench's `seed`, so a scene and its commands still
 * determine the run. Pure.
 */
const EPS = 1e-9;
/** The cosines and directions of 3-D rays: plain arrays, no allocation policy beyond what a trace needs. */
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit3 = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const scale3 = (v, s) => [v[0] * s, v[1] * s, v[2] * s];
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
/** Two unit vectors across `d`, for placing a beam's rays and for scattering: stable for any d. */
function across3(d) {
    const a = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], e1 = unit3(cross3(d, a));
    return [e1, cross3(d, e1)];
}
/** Henyey-Greenstein: the cosine of the angle between the incoming and the scattered direction, drawn from u in [0, 1). `g` is the mean cosine: 1 forward, 0 isotropic, -1 back. */
export function hgCosine(g, u) {
    if (Math.abs(g) < 1e-9)
        return 2 * u - 1;
    const t = (1 - g * g) / (1 - g + 2 * g * u);
    return (1 + g * g - t * t) / (2 * g);
}
/** A deterministic generator (mulberry32) from the bench's seed: one bench's scattering repeats byte for byte. */
function seeded(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
/**
 * Build a 3-D bench. `compile(x)` turns a number or an equation into (vars) => number. `paths` is what a 2-D viewer
 * draws (the bench seen from above, x and y) and `paths3d` is every segment in space with the power it carries and
 * the glass it travels in — the record an independent fixture reads.
 */
export function createOptics3d(spec, compile) {
    const num = x => compile(x ?? 0);
    const seed = spec.seed ?? 1;
    let random = seeded(seed);
    const sources = spec.sources.map(s => ({
        spec: s, at: s.at.map(num), dir: s.dir.map(num), rays: s.rays ?? 1, spread: s.spread, width: s.width,
        wavelength: s.wavelength ?? 550, power: s.power ?? 1,
    }));
    const elements = (spec.elements ?? []).map(e => e.type === 'glass'
        ? { type: 'glass', at: e.shape.at.map(num), shape: e.shape.type, r: e.shape.r, half: e.shape.half,
            n: e.n, b: e.cauchy_b ?? 0, coated: e.coated === true,
            coatingReflectance: typeof e.coatingReflectance === 'number' && Number.isFinite(e.coatingReflectance) ? Math.max(0, Math.min(1, e.coatingReflectance)) : null,
            absorption: e.absorption ?? 0, scattering: e.scattering }
        : e.type === 'lens'
            ? { type: 'lens', at: e.at.map(num), axis: e.axis.map(num), aperture: e.aperture, focal: num(e.focal) }
            : { type: e.type, at: e.at.map(num), normal: e.normal.map(num), radius: e.radius,
                ...(e.type === 'mirror' ? { reflectance: e.reflectance !== undefined ? compile(e.reflectance) : null } : {}) });
    const detectors = (spec.detectors ?? []).map(d => ({
        id: d.id, at: d.at.map(num), normal: d.normal.map(num), u: d.u.map(num), half: d.half, bins: d.bins ?? 64,
        power: new Float64Array(d.bins ?? 64),
    }));
    const bounces = spec.bounces ?? 32;
    let geo = [], paths = [], pathWl = [], seg3 = [], pathP = [], pathMedium = [], pathRayId = [], pathBounce = [], pathOpl = [];
    const bench = {
        spec, detectors,
        /** Detector totals and spot statistics along u by name: `<id>` power (W), `<id>_mean` mean position (m), `<id>_width` rms spread (m). */
        names: detectors.flatMap(d => [d.id, `${d.id}_mean`, `${d.id}_width`]),
        stats: new Float64Array(detectors.length * 3),
        /** The last trace, seen from above (x, y) and each segment's wavelength (nm): what the 2-D bench view draws. */
        get paths() { return { segments: Float32Array.from(paths), wavelengths: Float32Array.from(pathWl) }; },
        /** The last trace in space: segments [x0, y0, z0, x1, y1, z1, …], each one's wavelength, power, medium (a glass's index or -1), rayId, bounceIndex and cumulative optical path length (opl). */
        get paths3d() { return { segments: Float32Array.from(seg3), wavelengths: Float32Array.from(pathWl), powers: Float64Array.from(pathP), media: Int32Array.from(pathMedium), rayId: Int32Array.from(pathRayId), bounceIndex: Int32Array.from(pathBounce), opl: Float64Array.from(pathOpl) }; },
        geometry: [],
        trace(vars) {
            random = seeded(seed);
            geo = [];
            paths = [];
            pathWl = [];
            seg3 = [];
            pathP = [];
            pathMedium = [];
            pathRayId = [];
            pathBounce = [];
            pathOpl = [];
            const vec = v => v.map(f => f(vars));
            const live = elements.map((e, idx) => e.type === 'glass'
                ? { ...e, at: vec(e.at), before: e.b, idx }
                : e.type === 'lens'
                    ? { ...e, at: vec(e.at), axis: unit3(vec(e.axis)), focal: e.focal(vars), idx }
                    : { ...e, at: vec(e.at), normal: unit3(vec(e.normal)),
                        ...(e.type === 'mirror' ? { reflectance: e.reflectance ? Math.max(0, Math.min(1, e.reflectance(vars))) : 1 } : {}), idx });
            const liveDet = detectors.map((d, di) => {
                const normal = unit3(vec(d.normal)), u = unit3(vec(d.u)), v = unit3(cross3(normal, u));
                d.power.fill(0);
                d.sum = 0;
                d.sx = 0;
                d.sxx = 0;
                return { type: 'detector', at: vec(d.at), normal, u, v, half: d.half, det: d, di };
            });
            const all = [...live, ...liveDet];
            for (const e of all) geo.push(geometryOf(e));
            bench.geometry = geo;
            let nextRayId = 0;
            for (const s of sources) {
                const base = unit3(vec(s.dir)), origin = vec(s.at), n = s.rays, p = s.power / n, [e1, e2] = across3(base);
                for (let k = 0; k < n; k++) {
                    let o = origin, d = base;
                    if (s.width !== undefined && n > 1) {
                        const r = (s.width / 2) * Math.sqrt((k + 0.5) / n), a = k * 2.399963229728653;
                        o = add3(origin, add3(scale3(e1, r * Math.cos(a)), scale3(e2, r * Math.sin(a))));
                    }
                    else if (s.spread && n > 1) {
                        const c = 1 - ((k + 0.5) / n) * (1 - Math.cos(s.spread / 2)), sn = Math.sqrt(Math.max(0, 1 - c * c)), ph = k * 2.399963229728653;
                        d = unit3(add3(scale3(base, c), add3(scale3(e1, sn * Math.cos(ph)), scale3(e2, sn * Math.sin(ph)))));
                    }
                    traceRay3d(o, d, p, s.wavelength, all, nextRayId++);
                }
            }
            detectors.forEach((d, di) => {
                const mean = d.sum > 0 ? d.sx / d.sum : 0;
                bench.stats[3 * di] = d.sum;
                bench.stats[3 * di + 1] = mean;
                bench.stats[3 * di + 2] = d.sum > 0 ? Math.sqrt(Math.max(0, d.sxx / d.sum - mean * mean)) : 0;
                // Irradiance: power per metre across the detector's u axis.
                const binW = (2 * d.half[0]) / d.bins;
                if (binW > 0)
                    for (let b = 0; b < d.bins; b++)
                        d.power[b] /= binW;
            });
        },
        /** Detector bins (W/m) into a frame at each detector's layout offset. */
        record(out, entry) { entry.detectors.forEach((e, i) => out.set(detectors[i].power, e.at)); },
    };
    function geometryOf(e) {
        if (e.type === 'detector')
            return { type: 'detector', from: sub3(e.at, scale3(e.u, e.half[0])), to: add3(e.at, scale3(e.u, e.half[0])), id: e.det.id };
        if (e.type === 'glass' && e.shape === 'sphere') {
            const points = [];
            for (let i = 0; i < 24; i++) {
                const a = (i / 24) * 2 * Math.PI;
                points.push([e.at[0] + e.r * Math.cos(a), e.at[1] + e.r * Math.sin(a), e.at[2]]);
            }
            return { type: 'glass', points };
        }
        if (e.type === 'glass')
            return { type: 'glass', points: [
                [e.at[0] - e.half[0], e.at[1] - e.half[1], e.at[2]], [e.at[0] + e.half[0], e.at[1] - e.half[1], e.at[2]],
                [e.at[0] + e.half[0], e.at[1] + e.half[1], e.at[2]], [e.at[0] - e.half[0], e.at[1] + e.half[1], e.at[2]],
            ] };
        const across = e.type === 'lens' ? across3(e.axis)[0] : across3(e.normal)[0];
        return { type: e.type, from: sub3(e.at, scale3(across, e.aperture ?? e.radius)), to: add3(e.at, scale3(across, e.aperture ?? e.radius)) };
    }
    /** The nearest hit of this ray among every element and detector (t > 0), with the surface's outward normal. */
    function firstHit(o, d, all) {
        let best = null;
        for (const e of all) {
            let hit = null;
            if (e.type === 'glass' && e.shape === 'sphere') {
                const oc = sub3(o, e.at), b = dot3(oc, d), c = dot3(oc, oc) - e.r * e.r, disc = b * b - c;
                if (disc < 0)
                    continue;
                const s = Math.sqrt(disc);
                for (const t of [-b - s, -b + s])
                    if (t > EPS && (!hit || t < hit.t)) {
                        const p = add3(o, scale3(d, t));
                        hit = { t, p, n: unit3(sub3(p, e.at)), el: e };
                    }
            }
            else if (e.type === 'glass') {
                // An axis-aligned box: the last slab entered is the entry face, the first left is the exit face.
                let tmin = -Infinity, tmax = Infinity, nIn = null, nOut = null;
                for (let k = 0; k < 3; k++) {
                    const lo = e.at[k] - e.half[k], hi = e.at[k] + e.half[k];
                    if (Math.abs(d[k]) < 1e-15) {
                        if (o[k] < lo || o[k] > hi) {
                            tmax = -1;
                            break;
                        }
                        continue;
                    }
                    let t1 = (lo - o[k]) / d[k], t2 = (hi - o[k]) / d[k], s1 = -1, s2 = 1;
                    if (t1 > t2) {
                        const t = t1;
                        t1 = t2;
                        t2 = t;
                        s1 = 1;
                        s2 = -1;
                    }
                    if (t1 > tmin) {
                        tmin = t1;
                        nIn = [0, 0, 0];
                        nIn[k] = s1;
                    }
                    if (t2 < tmax) {
                        tmax = t2;
                        nOut = [0, 0, 0];
                        nOut[k] = s2;
                    }
                }
                if (tmax > tmin && tmax > EPS) {
                    if (tmin > EPS)
                        hit = { t: tmin, p: add3(o, scale3(d, tmin)), n: nIn, el: e };
                    else
                        // Started inside: the exit face.
                        hit = { t: tmax, p: add3(o, scale3(d, tmax)), n: nOut, el: e };
                }
            }
            else {
                // A lens is a disc whose axis is its normal; every other plane element names its normal.
                const normal = e.type === 'lens' ? e.axis : e.normal, den = dot3(d, normal);
                if (Math.abs(den) < 1e-15)
                    continue;
                const t = dot3(sub3(e.at, o), normal) / den;
                if (t <= EPS)
                    continue;
                const p = add3(o, scale3(d, t)), r = sub3(p, e.at);
                if (e.type === 'lens') {
                    if (Math.hypot(...sub3(r, scale3(e.axis, dot3(r, e.axis)))) > e.aperture)
                        continue;
                }
                else if (e.type === 'detector') {
                    if (Math.abs(dot3(r, e.u)) > e.half[0] || Math.abs(dot3(r, e.v)) > e.half[1])
                        continue;
                }
                else if (Math.hypot(...r) > e.radius)
                    continue;
                hit = { t, p, n: e.normal, el: e };
            }
            if (hit && (!best || hit.t < best.t))
                best = hit;
        }
        return best;
    }
    function pushSegment(o, d, reach, power, wl, medium, rayId, bounceIndex, opl) {
        const p = add3(o, scale3(d, reach));
        paths.push(o[0], o[1], p[0], p[1]);
        pathWl.push(wl);
        seg3.push(o[0], o[1], o[2], p[0], p[1], p[2]);
        pathP.push(power);
        pathMedium.push(medium ? medium.idx : -1);
        pathRayId.push(rayId);
        pathBounce.push(bounceIndex);
        pathOpl.push(opl);
        return p;
    }
    /** The glass a point is inside, if any: a source may begin inside a lens's glass, and a total reflection keeps it there. */
    function mediumAt(p, all) {
        for (const e of all)
            if (e.type === 'glass')
                if (e.shape === 'sphere' ? Math.hypot(...sub3(p, e.at)) <= e.r : sub3(p, e.at).every((x, k) => Math.abs(x) <= e.half[k]))
                    return e;
        return null;
    }
    function traceRay3d(o, d, power, wl, all, rayId) {
        const stack = [[o, d, power, 0, mediumAt(o, all), 0]], floor = power * 1e-6;
        while (stack.length) {
            const [orig, dir, p, from, medium, opl] = stack.pop();
            traceBranch3d(orig, dir, p, wl, from, medium, opl, rayId, stack, floor, all);
        }
    }
    function traceBranch3d(o, d, power, wl, from, medium, opl, rayId, stack, floor, all) {
        for (let bounce = from; bounce <= bounces; bounce++) {
            const best = firstHit(o, d, all);
            let reach = best ? best.t : 1e3, scatter = false;
            if (medium?.scattering) {
                const free = -Math.log(1 - random()) * medium.scattering.mfp;
                if (free < reach) {
                    reach = free;
                    scatter = true;
                }
            }
            if (medium?.absorption)
                power *= Math.exp(-medium.absorption * reach);
            const nMed = medium ? medium.n + medium.b / ((wl / 1000) ** 2) : 1;
            opl += nMed * reach;
            const p = pushSegment(o, d, reach, power, wl, medium, rayId, bounce, opl);
            if (power < floor)
                return;
            if (!best)
                return;
            if (scatter) {
                const st = medium.scattering;
                power *= st.albedo;
                if (power < floor)
                    return;
                const [e1, e2] = across3(d), c = hgCosine(st.g, random()), sn = Math.sqrt(Math.max(0, 1 - c * c)), ph = 2 * Math.PI * random();
                d = unit3(add3(scale3(d, c), add3(scale3(e1, sn * Math.cos(ph)), scale3(e2, sn * Math.sin(ph)))));
                o = p;
                continue;
            }
            const e = best.el;
            if (e.type === 'absorber')
                return;
            if (e.type === 'detector') {
                const r = sub3(p, e.at), along = dot3(r, e.u) + e.half[0], det = e.det;
                const bin = Math.min(det.bins - 1, Math.max(0, Math.floor((along / (2 * e.half[0])) * det.bins)));
                det.power[bin] += power;
                det.sum += power;
                det.sx += power * along;
                det.sxx += power * along * along;
                return;
            }
            if (e.type === 'mirror') {
                const R = e.reflectance;
                if (R >= 1) {
                    d = sub3(d, scale3(e.normal, 2 * dot3(d, e.normal)));
                }
                else if (R > 0) {
                    const rDir = sub3(d, scale3(e.normal, 2 * dot3(d, e.normal)));
                    if (power * R >= floor && bounce + 1 <= bounces)
                        stack.push([p, rDir, power * R, bounce + 1, medium, opl]);
                    power *= 1 - R;
                    if (power < floor)
                        return;
                }
            }
            else if (e.type === 'lens') {
                // Thin lens in 3-D: keep the ray's side of travel; the transverse slope gains -h / f.
                const along = dot3(d, e.axis);
                if (Math.abs(along) < 1e-12)
                    return;
                const h = sub3(sub3(p, e.at), scale3(e.axis, dot3(sub3(p, e.at), e.axis)));
                const across = sub3(d, scale3(e.axis, along));
                d = unit3(add3(scale3(e.axis, Math.sign(along)), sub3(scale3(across, 1 / Math.abs(along)), scale3(h, 1 / e.focal))));
            }
            else {
                // Glass: the outward normal faces the medium we are coming from; entry and exit follow from the ray.
                const entering = dot3(d, best.n) < 0, nn = entering ? best.n : scale3(best.n, -1);
                const nGlass = e.n + e.b / ((wl / 1000) ** 2), n1 = entering ? 1 : nGlass, n2 = entering ? nGlass : 1;
                const eta = n1 / n2, cosi = -dot3(d, nn), k = 1 - eta * eta * (1 - cosi * cosi);
                if (k < 0) {
                    // Total internal reflection: the ray stays in the glass.
                    d = add3(d, scale3(nn, 2 * cosi));
                }
                else {
                    const c2 = Math.sqrt(k);
                    let R = 0;
                    if (e.coatingReflectance !== null) {
                        R = e.coatingReflectance;
                    }
                    else if (!e.coated) {
                        // Fresnel: the reflected share stays in the medium it came from.
                        const rs = (n1 * cosi - n2 * c2) / (n1 * cosi + n2 * c2), rp = (n2 * cosi - n1 * c2) / (n2 * cosi + n1 * c2);
                        R = (rs * rs + rp * rp) / 2;
                    }
                    if (R > 0) {
                        if (power * R >= floor && bounce + 1 <= bounces)
                            stack.push([p, add3(d, scale3(nn, 2 * cosi)), power * R, bounce + 1, medium, opl]);
                        power *= 1 - R;
                        if (power < floor)
                            return;
                    }
                    d = unit3(add3(scale3(d, eta), scale3(nn, eta * cosi - c2)));
                    medium = entering ? e : null;
                }
            }
            o = p;
        }
    }
    return bench;
}
/** Build a bench. `compile(x)` turns a number or an equation into (vars) => number. */
export function createOptics(spec, compile) {
    if (spec.kind === 'rays3d')
        return createOptics3d(spec, compile);
    const num = x => compile(x ?? 0);
    const sources = spec.sources.map(s => ({ spec: s, at: s.at.map(num), dir: num(s.dir), rays: s.rays ?? 1, spread: s.spread, width: s.width, wavelength: s.wavelength ?? 550, power: s.power ?? 1 }));
    const elements = (spec.elements ?? []).map(e => e.type === 'lens' ? { type: 'lens', at: e.at.map(num), angle: num(e.angle ?? 0), aperture: e.aperture, focal: num(e.focal) } : e.type === 'glass' ? { type: 'glass', points: e.points, n: e.n, b: e.cauchy_b ?? 0, coated: e.coated === true, absorption: e.absorption ?? 0 } : { type: e.type, from: e.from.map(num), to: e.to.map(num) });
    const detectors = (spec.detectors ?? []).map(d => ({ id: d.id, from: d.from.map(num), to: d.to.map(num), bins: d.bins ?? 64, power: new Float64Array(d.bins ?? 64) }));
    const bounces = spec.bounces ?? 32;
    // Segments of the bench this step: [x0, y0, x1, y1, kind, element index, data...]
    let segs = [], paths = [], pathWl = [];
    const bench = {
        spec, detectors,
        /** Detector totals and spot statistics by name: `<id>` total power (W), `<id>_mean` mean position along it (m), `<id>_width` rms spread (m). */
        names: detectors.flatMap(d => [d.id, `${d.id}_mean`, `${d.id}_width`]),
        stats: new Float64Array(detectors.length * 3),
        /** The rays traced last step, for a viewer: Float32Array of segments [x0, y0, x1, y1, …] and each segment's wavelength (nm). */
        get paths() { return { segments: Float32Array.from(paths), wavelengths: Float32Array.from(pathWl) }; },
        /** The resolved geometry last traced, for a viewer: [{ type, from, to } | { type: 'glass', points }]. */
        geometry: [],
        trace(vars) {
            segs = [];
            paths = [];
            pathWl = [];
            const geo = [];
            elements.forEach((e, idx) => {
                if (e.type === 'lens') {
                    const cx = e.at[0](vars), cy = e.at[1](vars), a = e.angle(vars), f = e.focal(vars), ux = Math.cos(a), uy = Math.sin(a), px = -uy, py = ux, h = e.aperture / 2;
                    const from = [cx - px * h, cy - py * h], to = [cx + px * h, cy + py * h];
                    segs.push({ kind: 'lens', from, to, c: [cx, cy], axis: [ux, uy], plane: [px, py], f, idx });
                    geo.push({ type: 'lens', from, to, focal: f, axis: [ux, uy] });
                }
                else if (e.type === 'glass') {
                    const pts = e.points;
                    for (let i = 0; i < pts.length; i++)
                        segs.push({ kind: 'glass', from: pts[i], to: pts[(i + 1) % pts.length], glass: e, idx });
                    geo.push({ type: 'glass', points: pts });
                }
                else {
                    const from = [e.from[0](vars), e.from[1](vars)], to = [e.to[0](vars), e.to[1](vars)];
                    segs.push({ kind: e.type, from, to, idx });
                    geo.push({ type: e.type, from, to });
                }
            });
            detectors.forEach((d, di) => {
                const from = [d.from[0](vars), d.from[1](vars)], to = [d.to[0](vars), d.to[1](vars)];
                d.power.fill(0);
                d.sum = 0;
                d.sx = 0;
                d.sxx = 0;
                d.len = Math.hypot(to[0] - from[0], to[1] - from[1]);
                segs.push({ kind: 'detector', from, to, det: d, di });
                geo.push({ type: 'detector', from, to, id: d.id });
            });
            bench.geometry = geo;
            for (const s of sources) {
                const x = s.at[0](vars), y = s.at[1](vars), dir = s.dir(vars), n = s.rays, p = s.power / n;
                for (let k = 0; k < n; k++) {
                    let ox = x, oy = y, a = dir;
                    if (s.width !== undefined && n > 1) {
                        const off = (k / (n - 1) - 0.5) * s.width;
                        ox += -Math.sin(dir) * off;
                        oy += Math.cos(dir) * off;
                    }
                    else if (s.spread && n > 1)
                        a = dir + (k / (n - 1) - 0.5) * s.spread;
                    traceRay(ox, oy, Math.cos(a), Math.sin(a), p, s.wavelength);
                }
            }
            detectors.forEach((d, di) => {
                const mean = d.sum > 0 ? d.sx / d.sum : 0;
                bench.stats[3 * di] = d.sum;
                bench.stats[3 * di + 1] = mean;
                bench.stats[3 * di + 2] = d.sum > 0 ? Math.sqrt(Math.max(0, d.sxx / d.sum - mean * mean)) : 0;
                // Irradiance: power per metre of detector.
                const binW = d.len / d.bins;
                if (binW > 0)
                    for (let b = 0; b < d.bins; b++)
                        d.power[b] /= binW;
            });
        },
        /** Detector bins (W/m) into a frame at each detector's layout offset. */
        record(out, entry) { entry.detectors.forEach((e, i) => out.set(detectors[i].power, e.at)); }
    };
    function hitSeg(ox, oy, dx, dy, s) {
        const ex = s.to[0] - s.from[0], ey = s.to[1] - s.from[1], den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-15)
            return null;
        const fx = s.from[0] - ox, fy = s.from[1] - oy, t = (fx * ey - fy * ex) / den, u = (fx * dy - fy * dx) / den;
        if (t <= EPS || u < 0 || u > 1)
            return null;
        return { t, u };
    }
    function insideGlass(glass, x, y) {
        const pts = glass.points;
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const [xi, yi] = pts[i], [xj, yj] = pts[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi)
                inside = !inside;
        }
        return inside;
    }
    /** Traces a ray and every branch a bare glass face splits off it (a stack: deterministic order). */
    function traceRay(ox0, oy0, dx0, dy0, power0, wl) {
        const stack = [[ox0, oy0, dx0, dy0, power0, 0, null]], floor = power0 * 1e-6;
        while (stack.length) {
            const [x, y, u, v, p, b, m] = stack.pop();
            traceBranch(x, y, u, v, p, wl, b, m, stack, floor);
        }
    }
    /** One branch: `medium` is the glass it travels in (null: air); a split pushes the reflected branch onto `stack`. */
    function traceBranch(ox, oy, dx, dy, power, wl, from, medium, stack, floor) {
        for (let bounce = from; bounce <= bounces; bounce++) {
            let best = null;
            for (const s of segs) {
                const h = hitSeg(ox, oy, dx, dy, s);
                if (h && (!best || h.t < best.t))
                    best = { ...h, s };
            }
            const reach = best ? best.t : 1e3;
            paths.push(ox, oy, ox + dx * reach, oy + dy * reach);
            pathWl.push(wl);
            if (!best)
                return;
            if (medium?.absorption)
                power *= Math.exp(-medium.absorption * best.t);
            if (power < floor)
                return;
            const s = best.s, hx = ox + dx * best.t, hy = oy + dy * best.t;
            if (s.kind === 'absorber')
                return;
            if (s.kind === 'detector') {
                const d = s.det, along = best.u * d.len, bin = Math.min(d.bins - 1, Math.floor(best.u * d.bins));
                d.power[bin] += power;
                d.sum += power;
                d.sx += power * along;
                d.sxx += power * along * along;
                return;
            }
            let nx = 0, ny = 0;
            if (s.kind === 'mirror' || s.kind === 'glass') {
                const ex = s.to[0] - s.from[0], ey = s.to[1] - s.from[1], l = Math.hypot(ex, ey);
                nx = -ey / l;
                ny = ex / l;
                if (nx * dx + ny * dy > 0) {
                    nx = -nx;
                    ny = -ny;
                }
            }
            if (s.kind === 'mirror') {
                const dn = dx * nx + dy * ny;
                dx -= 2 * dn * nx;
                dy -= 2 * dn * ny;
            }
            else if (s.kind === 'lens') {
                // Thin lens: in the lens's frame (axis, plane), tan(out) = tan(in) - h / f, keeping the ray's side of travel.
                const along = dx * s.axis[0] + dy * s.axis[1], across = dx * s.plane[0] + dy * s.plane[1], hgt = (hx - s.c[0]) * s.plane[0] + (hy - s.c[1]) * s.plane[1];
                if (Math.abs(along) < 1e-12)
                    return;
                const sign = Math.sign(along), tanOut = across / Math.abs(along) - hgt / s.f, l = Math.hypot(1, tanOut);
                dx = (sign * s.axis[0] + tanOut * s.plane[0]) / l;
                dy = (sign * s.axis[1] + tanOut * s.plane[1]) / l;
            }
            else {
                // Glass: which side we are going to decides n1 and n2 (a point just beyond the hit).
                const g = s.glass, nGlass = g.n + g.b / ((wl / 1000) ** 2), entering = insideGlass(g, hx + dx * 1e-7, hy + dy * 1e-7);
                const n1 = entering ? 1 : nGlass, n2 = entering ? nGlass : 1, eta = n1 / n2, cosi = -(dx * nx + dy * ny), k = 1 - eta * eta * (1 - cosi * cosi);
                if (k < 0) {
                    dx += 2 * cosi * nx;
                    dy += 2 * cosi * ny;
                }
                else {
                    const c2 = Math.sqrt(k);
                    if (!g.coated) {
                        // Fresnel: the reflected share goes back into the medium it came from.
                        const rs = (n1 * cosi - n2 * c2) / (n1 * cosi + n2 * c2), rp = (n2 * cosi - n1 * c2) / (n2 * cosi + n1 * c2), R = (rs * rs + rp * rp) / 2;
                        if (power * R >= floor) {
                            const rx = dx + 2 * cosi * nx, ry = dy + 2 * cosi * ny, rl = Math.hypot(rx, ry);
                            stack.push([hx, hy, rx / rl, ry / rl, power * R, bounce + 1, medium]);
                        }
                        power *= 1 - R;
                    }
                    dx = eta * dx + (eta * cosi - c2) * nx;
                    dy = eta * dy + (eta * cosi - c2) * ny;
                    medium = entering ? g : null;
                }
                const l = Math.hypot(dx, dy);
                dx /= l;
                dy /= l;
            }
            ox = hx;
            oy = hy;
        }
    }
    return bench;
}
/** An approximate sRGB colour (0..1) of a visible wavelength in nm, for drawing a ray. */
export function wavelengthRgb(nm) {
    const l = nm;
    let r = 0, g = 0, b = 0;
    if (l < 440) {
        r = -(l - 440) / 60;
        b = 1;
    }
    else if (l < 490) {
        g = (l - 440) / 50;
        b = 1;
    }
    else if (l < 510) {
        g = 1;
        b = -(l - 510) / 20;
    }
    else if (l < 580) {
        r = (l - 510) / 70;
        g = 1;
    }
    else if (l < 645) {
        r = 1;
        g = -(l - 645) / 65;
    }
    else
        r = 1;
    const fade = l < 420 ? 0.3 + 0.7 * (l - 380) / 40 : l > 700 ? 0.3 + 0.7 * (780 - l) / 80 : 1;
    return [r, g, b].map(c => Math.max(0, Math.min(1, c * fade)));
}
