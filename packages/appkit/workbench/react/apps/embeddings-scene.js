/**
 * The embedding sphere's renderer (docs/home.md § the map): the 3D app's three.js over one point cloud, so 10 000
 * files are one draw. The shell's embeddings-view.js owns the frame, the data and the words; this module owns the
 * canvas: a translucent shell the points sit on (the far side shows through, dimmed), the points as flat dots of a
 * constant pixel size and one colour each (no light, no shading), the cluster labels as DOM text that fades as its
 * centroid turns away and gives way where it would overlap another (shown again on hover of its cluster), orbit
 * and zoom with an idle turn, a hover and a click found in screen space (a dot is a few pixels: a ray would miss it),
 * a lasso drawn over the canvas, and a flight to a file along the sphere. It degrades: a coarse pointer gets a
 * lighter mesh and a lower pixel ratio, a slow frame rate drops the pixel ratio, reduced motion turns nothing and
 * jumps instead of flying, nothing renders while the sphere is off screen or the tab is hidden, and a sphere off
 * screen for a moment (a tab in the background) gives its WebGL context back and makes it again when shown: a browser
 * holds only a few, and every Home has a sphere.
 *
 *   createEmbeddingScene(host, { theme, reducedMotion, onReady?, onHover(index | null, { x, y }), onSelect(index | null),
 *                                onLasso([[x, y], …]), onLost(reason) })
 *   → { setPoints({ positions, colors, sizes, count, points }) (embedding-map.js pointBuffers, and each point's
 *       [x, y, z]), setLabels([{ id, label, position, rank }]), showLabel(id | null),
 *       highlight({ selected, neighbours, many }), flyTo([x, y, z]), fit(), setAutoRotate(on), setLasso(on),
 *       setTheme(theme), project([x, y, z]) → [x, y] | null, dispose() }
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { labelOpacity, labelLayout } from '../../../../domain/world/embedding-map.js';
import { l10n } from '../../i18n.js';

const HOME = Object.freeze({ distance: 3.4, lift: 0.35 });
const SHELL_RADIUS = 0.978;
/** How long a sphere stays off screen before it gives its context back. */
const SLEEP_MS = 1500;
/**
 * A shell token (`--bg-1: 0 0% 2%`, an HSL triplet) as a three colour. The token is sRGB, as the page draws it; three
 * works in linear light, so the colour is converted on the way in (else a 4% surface renders as a 22% grey).
 */
function token(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const [h, s, l] = (v.match(/-?[\d.]+/g) ?? []).map(Number);
    return Number.isFinite(h) && Number.isFinite(s) && Number.isFinite(l) ? new THREE.Color().setHSL(h / 360, s / 100, l / 100, THREE.SRGBColorSpace) : new THREE.Color(fallback);
}
/**
 * A flat dot (domain/world/embedding-map.js `pointPixels`): a screen-space disc of `size` CSS pixels at every zoom, of one
 * colour, with no light on it. The colours stay the palette's sRGB: this shader writes them as they are, so a dot is
 * the swatch's colour. A ring (the selected file, its neighbours) is the same disc with its middle cut out, in one tint.
 * The disc's edge is a pixel of alpha; with the renderer's antialias, alpha to coverage smooths it without blending,
 * so the dots still write depth and the shell still dims the far side.
 */
const DOT_VERTEX = `
attribute float size;
uniform float ratio;
varying float vSize;
#ifdef TINT
uniform vec3 tint;
#else
attribute vec3 color;
#endif
varying vec3 vColor;
void main() {
#ifdef TINT
    vColor = tint;
#else
    vColor = color;
#endif
    vSize = size * ratio;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = vSize;
}`;
const DOT_FRAGMENT = `
uniform float opacity;
varying float vSize;
varying vec3 vColor;
void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0, aa = 2.0 / max(vSize, 1.0);
    float a = 1.0 - smoothstep(1.0 - aa, 1.0, r);
#ifdef RING
    a *= smoothstep(0.6 - aa, 0.6, r);
#endif
    if (a <= 0.01) discard;
    gl_FragColor = vec4(vColor, a * opacity);
}`;
const dotMaterialOf = ({ ring = false, tint = null, opacity = 1, ratio = 1 } = {}) => new THREE.ShaderMaterial({
    vertexShader: DOT_VERTEX, fragmentShader: DOT_FRAGMENT,
    defines: { ...(ring ? { RING: '' } : {}), ...(tint ? { TINT: '' } : {}) },
    uniforms: { ratio: { value: ratio }, opacity: { value: opacity }, ...(tint ? { tint: { value: new THREE.Color(tint) } } : {}) },
    transparent: ring, depthTest: !ring, depthWrite: !ring, alphaToCoverage: !ring,
});
const circle = (axis, n = 96) => {
    const pts = [];
    for (let i = 0; i <= n; i++) {
        const a = i / n * Math.PI * 2, c = Math.cos(a) * SHELL_RADIUS, s = Math.sin(a) * SHELL_RADIUS;
        pts.push(axis === 'y' ? new THREE.Vector3(c, 0, s) : axis === 'x' ? new THREE.Vector3(0, c, s) : new THREE.Vector3(c, s, 0));
    }
    return new THREE.BufferGeometry().setFromPoints(pts);
};
const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
/** A point between two camera positions along the sphere (the directions slerped, the distance lerped): never through it. */
function alongSphere(from, to, t, out) {
    const a = from.clone().normalize(), b = to.clone().normalize();
    const d = Math.min(1, Math.max(-1, a.dot(b))), omega = Math.acos(d);
    const distance = from.length() + (to.length() - from.length()) * t;
    if (omega < 1e-4)
        return out.copy(b).multiplyScalar(distance);
    // Antipodes have no one way round: lean the start a little, so the arc is one arc.
    if (Math.PI - omega < 1e-3)
        a.add(new THREE.Vector3(0.01, 0.02, 0)).normalize();
    const s = Math.sin(omega);
    return out.copy(a).multiplyScalar(Math.sin((1 - t) * omega) / s).addScaledVector(b, Math.sin(t * omega) / s).normalize().multiplyScalar(distance);
}

export function createEmbeddingScene(host, cb) {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false, hoverable = window.matchMedia?.('(hover: hover)').matches ?? true;
    const reduced = !!cb.reducedMotion;
    let ratio = Math.min(coarse ? 1.5 : 2, window.devicePixelRatio || 1);
    const labels = document.createElement('div');
    labels.className = 'map-labels';
    labels.setAttribute('aria-hidden', 'true');
    host.append(labels);
    const lassoSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    lassoSvg.setAttribute('class', 'map-lasso');
    const lassoPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    lassoSvg.append(lassoPath);
    host.append(lassoSvg);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 50);
    camera.position.set(0, HOME.lift, HOME.distance);
    camera.lookAt(0, 0, 0);
    const world = new THREE.Group();
    scene.add(world);
    const keep = [];
    const held = x => { keep.push(x); return x; };

    // The shell: the far side shows through it, dimmed, so a point behind reads as behind.
    const shellMaterial = held(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.86, depthWrite: true }));
    world.add(new THREE.Mesh(held(new THREE.SphereGeometry(SHELL_RADIUS, coarse ? 40 : 64, coarse ? 26 : 40)), shellMaterial));
    const lineMaterial = held(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.22 }));
    for (const axis of ['x', 'y', 'z'])
        world.add(new THREE.Line(held(circle(axis)), lineMaterial));
    const rim = new THREE.Mesh(held(new THREE.SphereGeometry(SHELL_RADIUS + 0.004, coarse ? 40 : 64, coarse ? 26 : 40)), held(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.2, side: THREE.BackSide })));
    world.add(rim);
    scene.add(camera);

    // The points: one point cloud of flat dots (nothing here is lit), its buffers remade only when more are needed than
    // they hold. The rings of the selected file and its neighbours are dots too, drawn over everything.
    const dotMaterial = held(dotMaterialOf({ ratio }));
    const dotGeometry = held(new THREE.BufferGeometry());
    const dots = new THREE.Points(dotGeometry, dotMaterial);
    dots.frustumCulled = false;
    world.add(dots);
    let capacity = 0, count = 0, positions = [], colors = null, sizes = null;
    const vec = new THREE.Vector3();
    const ringOf = (opacity, order) => {
        const material = held(dotMaterialOf({ ring: true, tint: 0xffffff, opacity, ratio }));
        const geometry = held(new THREE.BufferGeometry());
        const ring = new THREE.Points(geometry, material);
        ring.frustumCulled = false;
        ring.renderOrder = order;
        ring.visible = false;
        world.add(ring);
        return ring;
    };
    const selectedRing = ringOf(0.9, 3), neighbourRings = ringOf(0.55, 2);
    const setRings = (ring, list, scale) => {
        const n = list.filter(i => positions[i]).length, pos = new Float32Array(3 * n), size = new Float32Array(n);
        let k = 0;
        for (const i of list) {
            const p = positions[i];
            if (!p)
                continue;
            pos.set([p[0], p[1], p[2]], 3 * k);
            size[k++] = (sizes?.[i] ?? 6) * scale + 4;
        }
        // The last highlight's buffers go back to the GPU before the new ones are made.
        ring.geometry.dispose();
        ring.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        ring.geometry.setAttribute('size', new THREE.BufferAttribute(size, 1));
        ring.visible = n > 0;
    };
    const setRatioOfDots = r => { for (const m of [dotMaterial, selectedRing.material, neighbourRings.material]) m.uniforms.ratio.value = r; };
    let dim = { selected: null, neighbours: [], many: [] };
    // A change marks the scene dirty and asks for a frame (touch), so the loop, which rests when nothing moves, wakes.
    let width = 1, height = 1, dirty = true, raf = 0, visible = true, stopped = false;
    let renderer = null, canvas = null, controls = null;
    const schedule = () => { if (!raf && !stopped && renderer) raf = requestAnimationFrame(tick); };
    const touch = () => { dirty = true; schedule(); };

    const setTheme = () => {
        shellMaterial.color.copy(token('--bg-3', '#0f0f0f'));
        lineMaterial.color.copy(token('--text-4', '#404040'));
        rim.material.color.copy(token('--text-3', '#6b6b6b'));
        // The rings' shader writes its tint as it is: the token in sRGB, as the page draws it.
        selectedRing.material.uniforms.tint.value.copy(token('--brand', '#e6c15c')).convertLinearToSRGB();
        neighbourRings.material.uniforms.tint.value.copy(token('--text-1', '#eeeeee')).convertLinearToSRGB();
        touch();
    };
    setTheme();

    const resize = () => {
        width = Math.max(1, host.clientWidth);
        height = Math.max(1, host.clientHeight);
        renderer?.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        touch();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    let rotating = !reduced, idleTimer = 0;
    const rest = () => { if (!controls) return; controls.autoRotate = rotating && !reduced; if (controls.autoRotate) schedule(); };
    const lasso = { on: false, pts: null };

    /** A point's place on the host in CSS pixels, or null when the shell hides it or it is off the canvas. */
    const camDir = new THREE.Vector3();
    const project = p => {
        if (!p)
            return null;
        camDir.copy(camera.position).normalize();
        vec.set(p[0], p[1], p[2]);
        if (vec.dot(camDir) < 0.04)
            return null;
        vec.project(camera);
        if (vec.z > 1 || vec.x < -1.05 || vec.x > 1.05 || vec.y < -1.05 || vec.y > 1.05)
            return null;
        return [(vec.x + 1) / 2 * width, (1 - vec.y) / 2 * height];
    };
    /** The point under (x, y) within `tolerance` CSS px, nearest first; the far side does not count. */
    const pick = (x, y, tolerance = 9) => {
        let best = -1, bestD = tolerance * tolerance;
        for (let i = 0; i < count; i++) {
            const at = project(positions[i]);
            if (!at)
                continue;
            const dx = at[0] - x, dy = at[1] - y, d = dx * dx + dy * dy;
            if (d < bestD) {
                bestD = d;
                best = i;
            }
        }
        return best;
    };

    // The home view faces the points' mean direction: a layout that gathers on one side is met, not its empty side.
    const homeDir = new THREE.Vector3(0, HOME.lift, HOME.distance).normalize();
    const setPoints = ({ positions: flat, colors: rgb, sizes: px, count: n, points: pos }) => {
        const first = count === 0 && n > 0;
        const mean = new THREE.Vector3();
        for (const p of pos)
            mean.add(vec.set(p[0], p[1], p[2]));
        if (mean.length() > 0.05 * Math.max(1, n))
            homeDir.copy(mean.normalize());
        if (first && !flight) {
            camera.position.copy(homeDir).multiplyScalar(HOME.distance);
            camera.lookAt(0, 0, 0);
        }
        if (n > capacity) {
            capacity = Math.max(n, 1);
            dotGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * capacity), 3));
            dotGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(3 * capacity), 3));
            dotGeometry.setAttribute('size', new THREE.BufferAttribute(new Float32Array(capacity), 1));
        }
        count = n;
        positions = pos;
        colors = rgb.slice(0, 3 * n);
        sizes = px.slice(0, n);
        dotGeometry.attributes.position.array.set(flat.subarray(0, 3 * n));
        dotGeometry.attributes.position.needsUpdate = true;
        dotGeometry.attributes.size.array.set(sizes);
        dotGeometry.attributes.size.needsUpdate = true;
        dotGeometry.setDrawRange(0, n);
        applyDim();
        touch();
    };
    /** The dimming of a lasso's take: the rest blend into the shell. Neighbours and the selected keep their rings. */
    const applyDim = () => {
        if (!colors || !dotGeometry.attributes.color)
            return;
        // The dots' colours are sRGB (the shader writes them as they are): the shell's colour is blended in sRGB too.
        const arr = dotGeometry.attributes.color.array, many = dim.many.length ? new Set(dim.many) : null, shell = shellMaterial.color.clone().convertLinearToSRGB();
        for (let i = 0; i < count; i++) {
            const keepColor = !many || many.has(i) || i === dim.selected;
            const k = keepColor ? 1 : 0.18;
            arr[3 * i] = colors[3 * i] * k + shell.r * (1 - k);
            arr[3 * i + 1] = colors[3 * i + 1] * k + shell.g * (1 - k);
            arr[3 * i + 2] = colors[3 * i + 2] * k + shell.b * (1 - k);
        }
        dotGeometry.attributes.color.needsUpdate = true;
        touch();
    };
    const highlight = ({ selected = null, neighbours = [], many = [] } = {}) => {
        dim = { selected, neighbours, many };
        setRings(selectedRing, selected != null ? [selected] : [], 1.6);
        setRings(neighbourRings, neighbours, 1.3);
        applyDim();
    };

    // The cluster labels: DOM text placed over the canvas, measured once, and laid out so that none overlaps another
    // (domain/world/embedding-map.js `labelLayout`). One that gives way fades out; it shows while the pointer is on a
    // point of its cluster (`showLabel`).
    let labelEls = [], forcedLabel = null;
    const setLabels = list => {
        labels.replaceChildren();
        labelEls = list.map(l => {
            const el = document.createElement('span');
            el.className = 'map-label';
            el.setAttribute('translate', 'no');
            el.dataset.mapLabel = String(l.id);
            el.textContent = l.label;
            el.style.opacity = '0';
            labels.append(el);
            return { el, id: l.id, position: l.position, rank: l.rank ?? 0, w: 0, h: 0, shown: false };
        });
        touch();
    };
    const placeLabels = () => {
        camDir.copy(camera.position).normalize();
        const boxes = [];
        for (const l of labelEls) {
            const p = l.position;
            vec.set(p[0], p[1], p[2]);
            const o = labelOpacity(vec.dot(camDir));
            vec.multiplyScalar(1.06).project(camera);
            // A label's box is read once (its text does not change), when it is first laid out where it can be measured.
            if (!l.w && l.el.isConnected) {
                l.w = l.el.offsetWidth;
                l.h = l.el.offsetHeight;
            }
            boxes.push({ id: l.id, x: (vec.x + 1) / 2 * width, y: (1 - vec.y) / 2 * height, w: l.w || 8 * String(l.el.textContent).length, h: l.h || 14, rank: l.rank, opacity: o, shown: l.shown, l });
        }
        const shown = labelLayout(boxes, { forced: forcedLabel });
        for (const b of boxes) {
            const on = shown.has(b.id);
            b.l.shown = on;
            const o = on ? Math.max(b.opacity, b.id === forcedLabel ? 1 : 0) : 0;
            b.l.el.style.opacity = o.toFixed(2);
            b.l.el.classList.toggle('forced', b.id === forcedLabel);
            if (o > 0)
                b.l.el.style.transform = `translate(-50%, -50%) translate(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px)`;
        }
    };
    const showLabel = id => { if (forcedLabel !== (id ?? null)) { forcedLabel = id ?? null; touch(); } };

    // A flight: the camera moves round the sphere to put the point in front, keeping its distance; reduced motion jumps.
    let flight = null;
    const flyTo = (p, { distance = camera.position.length() } = {}) => {
        if (!p)
            return;
        const to = new THREE.Vector3(p[0], p[1], p[2]).normalize().multiplyScalar(distance);
        if (to.lengthSq() < 1e-6)
            to.set(0, HOME.lift, distance);
        if (controls)
            controls.autoRotate = false;
        clearTimeout(idleTimer);
        idleTimer = setTimeout(rest, 4000);
        if (reduced) {
            camera.position.copy(to);
            camera.lookAt(0, 0, 0);
            flight = null;
            touch();
            return;
        }
        flight = { from: camera.position.clone(), to, start: performance.now(), ms: 650 };
        touch();
    };
    const fit = () => flyTo(homeDir.toArray(), { distance: HOME.distance });

    // Hover and click in screen space; a press that moves is an orbit, not a click.
    let press = null, hovered = -1, hoverAt = null, hoverPending = false;
    const local = e => { const r = host.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const onMove = e => {
        if (lasso.on) {
            if (lasso.pts) {
                const { x, y } = local(e);
                lasso.pts.push([x, y]);
                lassoPath.setAttribute('d', `M${lasso.pts.map(q => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join('L')}`);
            }
            return;
        }
        if (!hoverable)
            return;
        hoverAt = local(e);
        hoverPending = true;
        touch();
    };
    const settleHover = () => {
        if (!hoverPending || !hoverAt)
            return;
        hoverPending = false;
        const i = press ? -1 : pick(hoverAt.x, hoverAt.y);
        if (i !== hovered) {
            hovered = i;
            if (canvas)
                canvas.style.cursor = i >= 0 ? 'pointer' : '';
            cb.onHover?.(i >= 0 ? i : null, hoverAt);
        }
    };
    const onLeave = () => { hoverAt = null; if (hovered !== -1) { hovered = -1; if (canvas) canvas.style.cursor = ''; cb.onHover?.(null, null); } };
    const onDown = e => {
        if (e.button !== undefined && e.button !== 0)
            return;
        const { x, y } = local(e);
        if (lasso.on) {
            lasso.pts = [[x, y]];
            lassoSvg.setPointerCapture?.(e.pointerId);
            e.preventDefault();
            return;
        }
        press = { x, y, t: performance.now() };
    };
    const onUp = e => {
        const { x, y } = local(e);
        if (lasso.on) {
            const pts = lasso.pts ?? [];
            lasso.pts = null;
            lassoPath.removeAttribute('d');
            if (pts.length >= 3)
                cb.onLasso?.(pts);
            return;
        }
        const was = press;
        press = null;
        if (!was || Math.hypot(x - was.x, y - was.y) > 5 || performance.now() - was.t > 500)
            return;
        const i = pick(x, y, coarse ? 16 : 9);
        cb.onSelect?.(i >= 0 ? i : null);
    };
    lassoSvg.addEventListener('pointermove', onMove);
    lassoSvg.addEventListener('pointerdown', onDown);
    lassoSvg.addEventListener('pointerup', onUp);
    const setLasso = on => {
        lasso.on = !!on;
        lasso.pts = null;
        lassoPath.removeAttribute('d');
        lassoSvg.classList.toggle('on', lasso.on);
        if (controls)
            controls.enabled = !lasso.on;
        if (lasso.on)
            onLeave();
    };
    // The browser took the context (too many, a GPU reset): said to the view. A loss the sphere asked for (sleep) is
    // not: its listener goes before the context does.
    const onLost = e => { e.preventDefault(); stop(); cb.onLost?.(l10n('workbench.ui.map-webgl-lost', 'The browser took the 3D view away (WebGL context lost)')); };

    /** The renderer, its canvas and the orbit: made when the sphere is shown, given back while it is off screen. */
    const frames = [];
    const makeRenderer = () => {
        renderer = new THREE.WebGLRenderer({ antialias: !coarse, alpha: true, powerPreference: 'low-power' });
        renderer.setPixelRatio(ratio);
        setRatioOfDots(ratio);
        canvas = renderer.domElement;
        canvas.className = 'map-canvas';
        canvas.setAttribute('aria-hidden', 'true');
        host.prepend(canvas);
        canvas.addEventListener('pointermove', onMove);
        canvas.addEventListener('pointerleave', onLeave);
        canvas.addEventListener('pointerdown', onDown);
        canvas.addEventListener('pointerup', onUp);
        canvas.addEventListener('webglcontextlost', onLost);
        controls = new OrbitControls(camera, canvas);
        Object.assign(controls, { enablePan: false, enableDamping: true, dampingFactor: 0.08, rotateSpeed: 0.55, zoomSpeed: 0.7, minDistance: 1.6, maxDistance: 6, autoRotate: rotating && !reduced, autoRotateSpeed: 0.45, enabled: !lasso.on });
        controls.addEventListener('start', () => { controls.autoRotate = false; clearTimeout(idleTimer); });
        controls.addEventListener('end', () => { clearTimeout(idleTimer); idleTimer = setTimeout(rest, 3500); });
        controls.addEventListener('change', touch);
        frames.length = 0;
        resize();
    };
    const dropRenderer = () => {
        if (!renderer)
            return;
        controls.dispose();
        controls = null;
        canvas.removeEventListener('webglcontextlost', onLost);
        renderer.dispose();
        renderer.forceContextLoss?.();
        canvas.remove();
        renderer = canvas = null;
        if (raf)
            cancelAnimationFrame(raf);
        raf = 0;
    };

    // The loop: only while on screen and the tab shows, and only a frame that changes something.
    let sleepTimer = 0;
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(es => {
        visible = es.some(x => x.isIntersecting);
        clearTimeout(sleepTimer);
        if (visible) {
            if (!renderer && !stopped)
                makeRenderer();
            schedule();
        }
        else
            sleepTimer = setTimeout(() => { if (!visible) dropRenderer(); }, SLEEP_MS);
    }) : null;
    io?.observe(host);
    // A host the shell took out of the document (a tab in the background) may get no intersection change: a slow
    // check of its connection sleeps the sphere, and wakes it when the host is back and on screen.
    const pulse = setInterval(() => {
        if (!host.isConnected) {
            visible = false;
            clearTimeout(sleepTimer);
            dropRenderer();
        }
        else if (!renderer && !stopped && host.getClientRects().length) {
            visible = true;
            makeRenderer();
            schedule();
        }
    }, 2000);
    const onVisibility = () => { if (!document.hidden) schedule(); };
    document.addEventListener('visibilitychange', onVisibility);
    function tick(now) {
        raf = 0;
        if (stopped || !visible || document.hidden || !renderer)
            return;
        if (flight) {
            const t = Math.min(1, (now - flight.start) / flight.ms);
            alongSphere(flight.from, flight.to, ease(t), camera.position);
            camera.lookAt(0, 0, 0);
            if (t >= 1)
                flight = null;
            dirty = true;
        }
        else if (controls.update())
            dirty = true;
        settleHover();
        if (dirty) {
            dirty = false;
            const t0 = performance.now();
            renderer.render(scene, camera);
            placeLabels();
            frames.push(performance.now() - t0);
            // A device that cannot keep 40 fps at this ratio draws fewer pixels: the sphere stays smooth over sharp.
            if (frames.length >= 45) {
                const sorted = [...frames].sort((a, b) => a - b), median = sorted[sorted.length >> 1];
                frames.length = 0;
                if (median > 24 && ratio > 1) {
                    ratio = 1;
                    renderer.setPixelRatio(ratio);
                    setRatioOfDots(ratio);
                    touch();
                }
            }
        }
        if (controls.autoRotate || flight || dirty || hoverPending)
            schedule();
    }
    const stop = () => { stopped = true; if (raf) cancelAnimationFrame(raf); raf = 0; };
    makeRenderer();
    schedule();

    return {
        setPoints, setLabels, showLabel, highlight, flyTo, fit, project,
        setAutoRotate: on => { rotating = !!on; rest(); },
        setLasso,
        setTheme: () => { setTheme(); applyDim(); schedule(); },
        dispose: () => {
            stop();
            clearTimeout(idleTimer);
            clearTimeout(sleepTimer);
            clearInterval(pulse);
            ro.disconnect();
            io?.disconnect();
            document.removeEventListener('visibilitychange', onVisibility);
            dropRenderer();
            for (const x of keep)
                x.dispose();
            labels.remove();
            lassoSvg.remove();
        },
    };
}
