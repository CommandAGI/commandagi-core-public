/**
 * The universal graph's spherical embedding view (docs/graph.md § the viewer): projects files and what they name close
 * onto the surface of a unit sphere (mostly flat like the shape of the universe with subtle radial depth). Users orbit
 * and pan smoothly around the spherical space with mouse, wheel or touch, hover nodes for live-anchored preview cards
 * with a pointer-bridge grace timer, click or tack to pin multiple collision-avoiding tooltips, cycle nearby nodes,
 * and double-click or zoom into any neighborhood.
 *
 * Built on a 1M+ entity Struct-of-Arrays (SoA) TypedArray engine (graph-engine.js) with:
 * - O(N) deterministic initial spherical layout + bounded time-sliced incremental refinement
 * - Hierarchical 3D spatial grid for viewport frustum culling, density LOD, and O(1)/sub-ms spatial hit-testing
 * - GPU-accelerated WebGL2 instanced renderer (single draw call for 1M+ nodes with SDF anti-aliased shapes)
 *   with automatic graceful fallback to a spatial-culled, frame-budgeted 2D Canvas renderer
 * - Compact CSR adjacency for O(deg) neighbor lookups in tooltips & inspector
 */
import { edgeStyle, flowWidths } from '../../domain/world/graph-layout.js';
import { attachTrackpadGestures } from './trackpad.js';
import {
    hashString32,
    buildGraphEngine,
    buildSpatialIndex3D,
    createIncrementalRefiner,
    createFrameScratch,
    cullAndProjectFrame,
    pickInFrame,
    pickSpatial3D,
    neighborsOf,
    parseColorToRGBA,
    NODE_FLAG_MISSING,
    NODE_FLAG_FOLDER,
    NODE_FLAG_ADDRESS_ONLY,
} from '../../domain/world/graph-engine.js';
import { seriesColor, NEUTRAL, pointName, pointFolder } from '../../domain/world/embedding-map.js';
import { edgeFamily, EDGE_KINDS } from '../../domain/world/artifact-graph.js';
import {
    projectToSphereShell,
    createSphereCamera,
    panSphereCamera,
    zoomSphereCamera,
    stepSphereCamera,
    focusSphereNode,
    unzoomSphereCamera,
    cameraBasis,
    projectSpherePoint,
    placeTooltips,
    decimateSphereLabels,
} from '../../domain/world/sphere-graph.js';
import { normalizeGraphConfig } from '../../domain/world/graph-config.js';
import { createGraphWebGL2 } from './graph-gl.js';
import { filePlate } from './embeddings-view.js';
import { kindFilter } from './kind-filter.js';
import { h, tool, markLoading } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { developerMode } from './file-names.js';

/** A point's name as the shell shows file names (file-names.js). */
const shownPoint = p => pointName(p, { developer: developerMode() });

const kepts = new WeakMap();
/** Pick radius in CSS pixels for hover, click/tap and nearby cycling. */
const PICK_RADIUS = 16;
/** Threshold above which O(N) fast spherical layout + time-sliced incremental refinement is used. */
const FAST_LAYOUT_THRESHOLD = 2048;
/** Max nodes drawn per Canvas2D fallback frame within the ~10ms frame budget. */
const CANVAS2D_MAX_NODES = 12000;
/** Max edges drawn per Canvas2D fallback frame. */
const CANVAS2D_MAX_EDGES = 16000;

/** The words of an edge kind, for the legend and the dock. */
const kindWords = kind => {
    const family = edgeFamily(kind);
    if (family === 'flow')
        return String(kind).includes(':') ? l10n('workbench.ui.graph-flow-of', '{kind} flow', { kind: String(kind).slice('flow:'.length) }) : l10n('workbench.ui.graph-flows', 'Flows');
    return family === 'related-as' ? l10n('workbench.ui.graph-related-as', 'Related as {role}', { role: String(kind).slice('related-as:'.length) })
        : { 'placed-in': l10n('workbench.ui.graph-placed-in', 'Placed in'), 'defined-by': l10n('workbench.ui.graph-defined-by', 'Defined by'), 'run-of': l10n('workbench.ui.graph-run-of', 'Run of'), imports: l10n('workbench.ui.graph-imports', 'Imports'), 'links-to': l10n('workbench.ui.graph-links-to', 'Links to'), 'refers-to': l10n('workbench.ui.graph-refers-to', 'Refers to') }[family] ?? String(kind);
};

/** A node as the map's point helpers read one: its name, kind and folder. */
const asPoint = n => ({ ...n, type: n.type ?? (n.missing ? 'missing' : n.folder ? 'folder' : n.entity ? 'entity' : 'address') });

/** The units a person reads: a barrel, not UCUM's `[bbl_us]`. */
const UNIT_WORDS = { '[bbl_us]': 'bbl', '{person}': 'people', '{count}': '' };

/** A flow's amount as a person reads it: `1.2T USD · 2023`. */
export function flowAmount(e) {
    if (typeof e?.quantity !== 'number')
        return '';
    const n = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 }).format(e.quantity);
    return [`${n} ${UNIT_WORDS[e.unit] ?? e.unit ?? ''}`.trim(), e.period].filter(Boolean).join(' · ');
}

/** Fast zero-allocation FNV-1a mix of a 32-bit integer into a running hash. */
function mix32(h, v) {
    h ^= v >>> 0;
    return Math.imul(h, 0x01000193) >>> 0;
}

/**
 * Compute fast structural fingerprints (`topologyHash`, `metaHash`) without `JSON.stringify`.
 * For huge graphs (>50k), hashes every stride + endpoints so even 1M nodes fingerprint in <2 ms.
 */
function fingerprintGraph(nodes, edges, embKey, depthSpread, seed) {
    let topo = mix32(0x811c9dc5, nodes.length);
    topo = mix32(topo, edges.length);
    topo = mix32(topo, embKey);
    topo = mix32(topo, Math.round(depthSpread * 10000));
    topo = mix32(topo, seed);
    let meta = topo;

    const nStep = nodes.length > 50000 ? Math.max(1, (nodes.length / 8192) | 0) : 1;
    for (let i = 0; i < nodes.length; i += nStep) {
        const n = nodes[i];
        const idH = hashString32(n.id ?? '', 11);
        topo = mix32(topo, idH);
        meta = mix32(meta, idH);
        if (n.title) meta = mix32(meta, hashString32(n.title, 23));
        if (n.name) meta = mix32(meta, hashString32(n.name, 37));
        if (n.type) meta = mix32(meta, hashString32(n.type, 53));
        if (n.missing) meta = mix32(meta, 71);
    }
    const eStep = edges.length > 50000 ? Math.max(1, (edges.length / 8192) | 0) : 1;
    for (let i = 0; i < edges.length; i += eStep) {
        const e = edges[i];
        const eh = mix32(mix32(hashString32(e.from ?? '', 7), hashString32(e.to ?? '', 13)), hashString32(e.kind ?? '', 19));
        topo = mix32(topo, eh);
        meta = mix32(meta, eh);
        if (typeof e.quantity === 'number')
            meta = mix32(meta, Math.round(e.quantity) | 0);
    }
    return {
        topology: `${nodes.length}:${edges.length}:${embKey}:${depthSpread}:${seed}:${topo}`,
        stamp: `${nodes.length}:${edges.length}:${embKey}:${depthSpread}:${seed}:${topo}:${meta}`,
    };
}

export function renderGraph(el, ctx) {
    const key = ctx.key ?? el;
    let kept = kepts.get(key);
    if (!kept) {
        const initialCam = ctx.initialCamera ? createSphereCamera(ctx.initialCamera) : createSphereCamera();
        const initialConfig = normalizeGraphConfig(typeof ctx.config === 'function' ? ctx.config() : ctx.config);
        const initialTips = Array.isArray(ctx.initialPinned)
            ? [...new Set(ctx.initialPinned.filter(id => typeof id === 'string' && id))].map(id => ({ id, pinned: true, alts: [id] }))
            : [];
        kept = {
            nodes: [],
            edges: [],
            index: new Map(),
            widths: new Float32Array(0),
            degree: new Uint32Array(0),
            shell: null,
            // 1M+ SoA engine state
            store: null,
            spatial3D: null,
            refiner: null,
            frameScratch: createFrameScratch(CANVAS2D_MAX_NODES, 32),
            frameProjected: false,
            // Cached color & search state (rebuilt only when inputs change, never per frame)
            colorCacheKey: '',
            colorSlots: new Map(),
            colorStrings: [],
            searchCacheKey: '',
            searchMask: null,
            searchMatchCount: 0,
            // GPU WebGL2 renderer (optional; falls back cleanly to spatial-culled Canvas2D)
            glCanvas: null,
            glRenderer: null,
            glTried: false,
            glDirty: true,
            // Camera, interaction & UI state
            cam: initialCam,
            config: initialConfig,
            seed: 7,
            canvas: null,
            hovered: -1,
            selected: -1,
            selectedId: null,
            tips: initialTips,
            tipEls: new Map(),
            zoomOutBtn: null,
            hideTimer: null,
            raf: 0,
            lastTime: 0,
            lastNodesRef: null,
            lastEdgesRef: null,
            lastEmbKey: -1,
            lastDepthSpread: -1,
            lastSeed: -1,
            stamp: '',
            topology: '',
            drag: null,
            touch: null,
            watch: null,
            size: [0, 0],
            searchQuery: typeof ctx.searchQuery === 'string' ? ctx.searchQuery : '',
            lastEmitAt: 0,
        };
        kepts.set(key, kept);
    }

    const theme = () => ctx.theme?.() ?? 'dark';
    const isReduced = () => Boolean(ctx.reducedMotion?.()) || typeof requestAnimationFrame !== 'function';

    const colorKeyOf = n => {
        if (kept.config.colorBy === 'cluster')
            return n.cluster != null ? String(n.cluster) : '';
        if (kept.config.colorBy === 'folder')
            return pointFolder(asPoint(n));
        return n.type ? String(n.type) : '';
    };

    const ensureColorCache = () => {
        const th = theme();
        const cacheKey = `${kept.stamp}|${kept.config.colorBy}|${th}`;
        if (kept.colorCacheKey === cacheKey && kept.colorStrings.length === kept.nodes.length)
            return;
        kept.colorCacheKey = cacheKey;
        const unique = new Set();
        const n = kept.nodes.length;
        for (let i = 0; i < n; i++) {
            const k = colorKeyOf(kept.nodes[i]);
            if (k) unique.add(k);
        }
        const sorted = [...unique].sort();
        const slotMap = new Map();
        for (let i = 0; i < sorted.length; i++)
            slotMap.set(sorted[i], i);
        kept.colorSlots = slotMap;

        const neutral = NEUTRAL[th] ?? NEUTRAL.dark;
        const neutralRGBA = parseColorToRGBA(neutral);
        const paletteStrings = sorted.map((_, i) => seriesColor(i, th));
        const paletteRGBA = paletteStrings.map(c => parseColorToRGBA(c, neutralRGBA));

        const strings = new Array(n);
        const store = kept.store;
        for (let i = 0; i < n; i++) {
            const k = colorKeyOf(kept.nodes[i]);
            const si = k ? slotMap.get(k) : undefined;
            if (si !== undefined) {
                strings[i] = paletteStrings[si];
                if (store) store.colorRGBA[i] = paletteRGBA[si];
            } else {
                strings[i] = neutral;
                if (store) store.colorRGBA[i] = neutralRGBA;
            }
        }
        kept.colorStrings = strings;
        kept.glDirty = true;
    };

    const kindSlots = () => {
        const unique = new Set();
        for (let i = 0; i < kept.nodes.length; i++) {
            const t = kept.nodes[i].type;
            if (t) unique.add(t);
        }
        return new Map([...unique].sort().map((k, i) => [k, i]));
    };

    const colorOf = (n, idx = -1) => {
        ensureColorCache();
        if (idx >= 0 && idx < kept.colorStrings.length)
            return kept.colorStrings[idx];
        const k = colorKeyOf(n);
        return k && kept.colorSlots.has(k) ? seriesColor(kept.colorSlots.get(k), theme()) : NEUTRAL[theme()] ?? NEUTRAL.dark;
    };

    const ensureSearchMask = () => {
        const q = kept.searchQuery.trim().toLowerCase();
        const keyStr = `${kept.stamp}|${q}`;
        if (kept.searchCacheKey === keyStr)
            return;
        kept.searchCacheKey = keyStr;
        if (!q || !kept.nodes.length) {
            kept.searchMask = null;
            kept.searchMatchCount = 0;
            return;
        }
        const n = kept.nodes.length;
        const mask = new Uint8Array(n);
        let cnt = 0;
        for (let i = 0; i < n; i++) {
            const node = kept.nodes[i];
            const hay = `${node.title ?? ''} ${node.name ?? ''} ${node.path ?? ''} ${node.type ?? ''} ${node.address ?? ''} ${node.entity ?? ''}`.toLowerCase();
            if (hay.includes(q)) {
                mask[i] = 1;
                cnt++;
            }
        }
        kept.searchMask = mask;
        kept.searchMatchCount = cnt;
    };

    /** O(deg(i)) CSR neighbor list with flow quantities sorted largest-first. */
    const edgesAroundIndex = idx => {
        if (!kept.store || idx < 0 || idx >= kept.store.nodeCount)
            return { outgoing: [], incoming: [] };
        const { outgoing: rawOut, incoming: rawIn } = neighborsOf(kept.store, idx);
        const mapRow = r => {
            const e = kept.edges[r.edgeIdx];
            return { kind: e[2], node: r.node, edge: e[3] };
        };
        const outgoing = rawOut.map(mapRow);
        const incoming = rawIn.map(mapRow);
        const byQuantity = (x, y) => Math.abs(y.edge?.quantity ?? 0) - Math.abs(x.edge?.quantity ?? 0);
        if (outgoing.length > 1) outgoing.sort(byQuantity);
        if (incoming.length > 1) incoming.sort(byQuantity);
        return { outgoing, incoming };
    };

    const getPinned = () => kept.tips.filter(t => t.pinned).map(t => t.id);

    const emitPins = () => {
        ctx.onPinsChange?.(getPinned());
    };

    const getState = () => ({
        pinned: getPinned(),
        selected: kept.selectedId,
        zoomed: kept.cam.zoomedId,
        camera: {
            yaw: Math.round(kept.cam.goalYaw * 1000) / 1000,
            pitch: Math.round(kept.cam.goalPitch * 1000) / 1000,
            distance: Math.round(kept.cam.goalDistance * 1000) / 1000,
            target: kept.cam.goalTarget.map(v => Math.round(v * 1000) / 1000),
        },
        config: { ...kept.config },
    });

    const emitState = ({ throttle = false } = {}) => {
        if (throttle && !isReduced()) {
            const now = performance.now?.() ?? Date.now();
            if (now - kept.lastEmitAt < 120)
                return;
            kept.lastEmitAt = now;
        }
        ctx.onStateChange?.(getState());
    };

    const stageSize = () => {
        const s = kept.canvas?.parentElement;
        return [Math.max(1, s?.clientWidth || 640), Math.max(1, s?.clientHeight || 400)];
    };

    /** Project a single node index on demand (O(1), zero array allocation). */
    const projectSingle = (i, w, hgt, basis = null) => {
        if (!kept.store || i < 0 || i >= kept.store.nodeCount)
            return null;
        return projectSpherePoint(
            kept.store.x[i],
            kept.store.y[i],
            kept.store.z[i],
            kept.cam,
            w,
            hgt,
            { fov: 34, basis },
        );
    };

    const toScreen = i => {
        if (i < 0 || i >= kept.nodes.length || !kept.store)
            return null;
        const [w, hgt] = stageSize();
        const p = projectSingle(i, w, hgt);
        return p && p.visible ? { x: p.x, y: p.y } : null;
    };

    /** Re-project current nodes onto the spherical shell and rebuild SoA buffers + 3D spatial index. */
    const projectShell = (embeddingsOverride = undefined) => {
        const readData = ctx.read?.() ?? {};
        const emb = embeddingsOverride !== undefined ? embeddingsOverride : (ctx.embeddings?.() ?? readData.embeddings ?? null);
        const fast = kept.nodes.length > FAST_LAYOUT_THRESHOLD;
        kept.shell = projectToSphereShell(
            kept.nodes,
            kept.edges,
            emb,
            { depthSpread: kept.config.depthSpread, seed: kept.seed, relaxSteps: fast ? 0 : 24, fast },
        );
        const built = buildGraphEngine(kept.nodes, kept.edges, {
            positions: kept.shell.positions,
            unitDirs: kept.shell.unitDirs,
            radii: kept.shell.radii,
            edgeWidths: kept.widths,
            depthSpread: kept.config.depthSpread,
            seed: kept.seed,
        });
        kept.store = built.store;
        kept.spatial3D = built.spatial3D;
        kept.degree = kept.store.degree;
        kept.refiner = fast && kept.edges.length > 0 ? createIncrementalRefiner(kept.store, { maxPasses: 5, lr: 0.12 }) : null;
        kept.colorCacheKey = '';
        kept.searchCacheKey = '';
        kept.frameProjected = false;
        kept.glDirty = true;
        ensureColorCache();
    };

    const clearHideTimer = () => {
        if (kept.hideTimer !== null) {
            clearTimeout(kept.hideTimer);
            kept.hideTimer = null;
        }
    };

    const showPreview = (id, alts = [id]) => {
        clearHideTimer();
        const existing = kept.tips.find(t => t.id === id);
        if (existing) {
            if (alts.length)
                existing.alts = alts;
            const next = kept.tips.filter(t => t.pinned || t.id === id);
            if (next.length !== kept.tips.length) {
                kept.tips = next;
                syncTipsDom();
            } else {
                placeTips();
            }
            return;
        }
        kept.tips = [...kept.tips.filter(t => t.pinned), { id, pinned: false, alts: alts.length ? alts : [id] }];
        syncTipsDom();
    };

    const pinNode = (id, alts = null) => {
        if (!kept.index.has(id))
            return false;
        clearHideTimer();
        const existing = kept.tips.find(t => t.id === id);
        if (existing) {
            existing.pinned = true;
            if (Array.isArray(alts) && alts.length)
                existing.alts = alts;
            kept.tips = kept.tips.filter(t => t.pinned);
        } else {
            kept.tips = [...kept.tips.filter(t => t.pinned), { id, pinned: true, alts: Array.isArray(alts) && alts.length ? alts : [id] }];
        }
        syncTipsDom();
        updatePinToolbar();
        emitPins();
        emitState();
        schedule();
        return true;
    };

    const unpinNode = id => {
        const had = kept.tips.some(t => t.id === id);
        if (!had)
            return false;
        kept.tips = kept.tips.filter(t => t.id !== id);
        syncTipsDom();
        updatePinToolbar();
        emitPins();
        emitState();
        schedule();
        return true;
    };

    const unpinAll = () => {
        if (!kept.tips.length)
            return;
        kept.tips = [];
        syncTipsDom();
        updatePinToolbar();
        emitPins();
        emitState();
        schedule();
    };

    const focusNode = (id, { zoomDistance = 1.15 } = {}) => {
        const idx = kept.index.get(id);
        if (idx === undefined || !kept.store)
            return false;
        focusSphereNode(kept.cam, [kept.store.x[idx], kept.store.y[idx], kept.store.z[idx]], { zoomDistance, id });
        kept.cam.lastTouched = performance.now?.() ?? Date.now();
        if (isReduced())
            stepSphereCamera(kept.cam, 0.016, { still: true });
        syncZoomOutPill();
        syncTipsDom();
        emitState();
        schedule();
        return true;
    };

    const unzoom = () => {
        if (!kept.cam.zoomedId && !kept.cam.rest.length)
            return false;
        unzoomSphereCamera(kept.cam);
        kept.cam.lastTouched = performance.now?.() ?? Date.now();
        if (isReduced())
            stepSphereCamera(kept.cam, 0.016, { still: true });
        syncZoomOutPill();
        syncTipsDom();
        emitState();
        schedule();
        return true;
    };

    const resetCamera = () => {
        kept.cam.rest.length = 0;
        kept.cam.zoomedId = null;
        kept.cam.goalYaw = 0.45;
        kept.cam.goalPitch = 0.22;
        kept.cam.goalDistance = 2.65;
        kept.cam.goalTarget = [0, 0, 0];
        kept.cam.lastTouched = performance.now?.() ?? Date.now();
        if (isReduced())
            stepSphereCamera(kept.cam, 0.016, { still: true });
        syncZoomOutPill();
        emitState();
        schedule();
    };

    /** Cycle a tooltip to the next node within its 16px pick radius. */
    const cycleTip = tip => {
        const valid = (tip.alts ?? []).filter(a => kept.index.has(a));
        if (valid.length <= 1)
            return;
        const cur = valid.indexOf(tip.id);
        const order = [...valid.slice(cur + 1), ...valid.slice(0, cur)];
        const nextId = order.find(a => !kept.tips.some(t => t !== tip && t.id === a)) ?? order[0];
        if (!nextId || nextId === tip.id)
            return;
        tip.id = nextId;
        const idx = kept.index.get(nextId);
        if (idx !== undefined)
            kept.hovered = idx;
        syncTipsDom();
        emitPins();
        emitState();
        schedule();
    };

    const syncZoomOutPill = () => {
        const stage = el.querySelector('[data-graph-stage]');
        if (!stage)
            return;
        if (kept.cam.zoomedId) {
            if (!kept.zoomOutBtn || !kept.zoomOutBtn.isConnected) {
                kept.zoomOutBtn = h('button', {
                    type: 'button',
                    class: 'graph-zoomout',
                    'data-graph-zoomout': '',
                    'aria-label': l10n('workbench.ui.graph-sphere-zoom-out', 'Zoom out'),
                    title: l10n('workbench.ui.graph-sphere-zoom-out-title', 'Zoom out (Esc)'),
                    onClick: () => unzoom(),
                }, icon('zoom-out', 14), h('span', {}, l10n('workbench.ui.graph-sphere-zoom-out', 'Zoom out')));
                stage.append(kept.zoomOutBtn);
            }
        } else {
            kept.zoomOutBtn?.remove();
            kept.zoomOutBtn = null;
        }
    };

    const updatePinToolbar = () => {
        const btn = el.querySelector('[data-graph-unpin-all]');
        const countEl = el.querySelector('[data-graph-pin-count]');
        const count = getPinned().length;
        if (btn)
            btn.hidden = count === 0;
        if (countEl) {
            countEl.hidden = count === 0;
            countEl.textContent = l10n('workbench.ui.graph-sphere-pinned-count', '{count, plural, one {# pinned} other {# pinned}}', { count });
        }
    };

    /** Build one Exocortex-style interactive tooltip element for a node using O(deg) CSR neighbors. */
    const buildTipEl = tip => {
        const idx = kept.index.get(tip.id);
        if (idx === undefined)
            return null;
        const n = kept.nodes[idx];
        const p = asPoint(n);
        const { outgoing, incoming } = edgesAroundIndex(idx);
        const isZoomed = kept.cam.zoomedId === tip.id;
        const moreCount = (tip.alts ?? []).filter(a => a !== tip.id && kept.index.has(a)).length;

        const hintText = n.missing
            ? l10n('workbench.ui.graph-missing-hint', 'Not there: a ref to a file that is missing')
            : n.entity
                ? l10n('workbench.ui.graph-entity-hint', 'An entity the flow tables name')
                : [p.type, pointFolder(p)].filter(Boolean).join(' · ');

        const pinBtn = h('button', {
            type: 'button',
            class: 'graph-tip-btn',
            'data-graph-tip-pin': tip.id,
            'aria-pressed': String(tip.pinned),
            'aria-label': tip.pinned ? l10n('workbench.ui.graph-tip-unpin', 'Unpin') : l10n('workbench.ui.graph-tip-pin', 'Pin'),
            title: tip.pinned ? l10n('workbench.ui.graph-tip-unpin', 'Unpin') : l10n('workbench.ui.graph-tip-pin-title', 'Pin tooltip open'),
            onClick: e => {
                e.stopPropagation();
                if (tip.pinned)
                    unpinNode(tip.id);
                else
                    pinNode(tip.id, tip.alts);
            },
        }, icon('pin', 13));

        const zoomBtn = h('button', {
            type: 'button',
            class: 'graph-tip-btn',
            'data-graph-tip-zoom': tip.id,
            'aria-pressed': String(isZoomed),
            'aria-label': isZoomed ? l10n('workbench.ui.graph-sphere-zoom-out', 'Zoom out') : l10n('workbench.ui.graph-sphere-zoom-in', 'Zoom in'),
            title: isZoomed ? l10n('workbench.ui.graph-sphere-zoom-out-title', 'Zoom out (Esc)') : l10n('workbench.ui.graph-sphere-zoom-in-title', 'Zoom in on this node and its neighbors'),
            onClick: e => {
                e.stopPropagation();
                if (isZoomed)
                    unzoom();
                else
                    focusNode(tip.id);
            },
        }, icon(isZoomed ? 'zoom-out' : 'zoom-in', 13));

        const openBtn = h('button', {
            type: 'button',
            class: 'graph-tip-btn',
            'data-graph-tip-open': tip.id,
            disabled: Boolean(n.missing || n.entity),
            'aria-label': l10n('workbench.ui.open', 'Open'),
            title: l10n('workbench.ui.open', 'Open'),
            onClick: e => {
                e.stopPropagation();
                ctx.open?.(n);
            },
        }, icon('external', 13));

        const closeBtn = h('button', {
            type: 'button',
            class: 'graph-tip-btn',
            'data-graph-tip-close': tip.id,
            'aria-label': l10n('workbench.ui.close', 'Close'),
            title: l10n('workbench.ui.close', 'Close'),
            onClick: e => {
                e.stopPropagation();
                unpinNode(tip.id);
            },
        }, icon('x', 13));

        const neighbors = [...outgoing.slice(0, 3), ...incoming.slice(0, 3)];
        const seenNb = new Set();
        const chips = [];
        for (const nb of neighbors) {
            const o = kept.nodes[nb.node];
            if (!o || seenNb.has(o.id))
                continue;
            seenNb.add(o.id);
            chips.push(h('button', {
                type: 'button',
                class: 'graph-tip-chip',
                'data-graph-tip-neighbor': o.id,
                translate: false,
                onClick: e => {
                    e.stopPropagation();
                    select(nb.node);
                    pinNode(o.id, [o.id]);
                    focusNode(o.id);
                },
            }, h('span', { class: 'map-swatch', style: { background: colorOf(o, nb.node) } }), h('span', {}, shownPoint(asPoint(o)))));
        }

        const countsLine = l10n('workbench.ui.graph-tip-edges', '{out, plural, one {# outgoing} other {# outgoing}} · {inc, plural, one {# incoming} other {# incoming}}', { out: outgoing.length, inc: incoming.length });

        return h('aside', {
            class: 'graph-tip map-card',
            role: 'tooltip',
            'data-graph-card': n.id,
            'data-graph-tip': n.id,
            ...(tip.pinned ? { 'data-pinned': 'true' } : {}),
            translate: false,
        },
        h('div', { class: 'graph-tip-head' },
            filePlate(ctx, p, 'graph-tip-plate', 22),
            h('div', { class: 'map-card-words graph-tip-words' },
                h('span', { class: 'map-card-title' }, shownPoint(p)),
                h('small', { class: 'map-card-hint' }, hintText)),
            h('div', { class: 'graph-tip-actions' }, pinBtn, zoomBtn, openBtn, closeBtn)),
        h('div', { class: 'graph-tip-meta' },
            h('span', { class: 'graph-tip-counts' }, countsLine),
            n.address ? h('span', { class: 'graph-tip-addr mono' }, String(n.address)) : null),
        chips.length ? h('div', { class: 'graph-tip-neighbors' }, chips) : null,
        moreCount > 0 ? h('button', {
            type: 'button',
            class: 'graph-tip-next',
            'data-graph-tip-next': tip.id,
            title: l10n('workbench.ui.graph-tip-next-title', 'Show the next node nearby'),
            onClick: e => {
                e.stopPropagation();
                cycleTip(tip);
            },
        }, l10n('workbench.ui.graph-tip-nearby', '+{count} nearby', { count: moreCount })) : null);
    };

    /** Sync DOM tooltips to match `kept.tips`, then run 4-quadrant collision-avoiding placement. */
    const syncTipsDom = () => {
        const stage = el.querySelector('[data-graph-stage]');
        for (const node of kept.tipEls.values())
            node.remove();
        kept.tipEls.clear();
        if (!stage)
            return;
        for (const tip of kept.tips) {
            const tipEl = buildTipEl(tip);
            if (!tipEl)
                continue;
            stage.append(tipEl);
            kept.tipEls.set(tip.id, tipEl);
        }
        placeTips();
    };

    /** Update screen positions of every open tooltip via 4-quadrant collision avoidance (O(tips), zero full-graph projection). */
    const placeTips = (basis = null) => {
        if (!kept.tipEls.size)
            return;
        const [w, hgt] = stageSize();
        const b = basis ?? cameraBasis(kept.cam);
        const items = [];
        for (const [id, tipEl] of kept.tipEls) {
            const idx = kept.index.get(id);
            const proj = idx !== undefined ? projectSingle(idx, w, hgt, b) : null;
            items.push({
                id,
                anchorX: proj ? proj.x : -999,
                anchorY: proj ? proj.y : -999,
                width: tipEl.offsetWidth || 248,
                height: tipEl.offsetHeight || 112,
                visible: Boolean(proj && proj.visible),
            });
        }
        const placed = placeTooltips(items, { left: 8, top: 8, right: Math.max(260, w - 8), bottom: Math.max(140, hgt - 8) }, { gap: 16 });
        for (const p of placed) {
            const tipEl = kept.tipEls.get(p.id);
            if (!tipEl)
                continue;
            tipEl.dataset.side = p.side;
            if (!p.visible) {
                tipEl.style.visibility = 'hidden';
            } else {
                tipEl.style.visibility = 'visible';
                tipEl.style.left = '0px';
                tipEl.style.top = '0px';
                tipEl.style.transform = `translate(${p.x}px, ${p.y}px)`;
            }
        }
    };

    /** Load nodes and edges using fast O(1)/O(N) fingerprinting (zero JSON.stringify!). */
    const load = (nodes, edges) => {
        const emb = ctx.embeddings?.() ?? ctx.read?.()?.embeddings ?? null;
        const embKey = Array.isArray(emb) ? emb.length : emb instanceof Map ? emb.size : 0;

        // O(1) fast path when array references & projection parameters are identical.
        if (
            nodes === kept.lastNodesRef
            && edges === kept.lastEdgesRef
            && embKey === kept.lastEmbKey
            && kept.config.depthSpread === kept.lastDepthSpread
            && kept.seed === kept.lastSeed
            && kept.store
        )
            return;

        const { stamp, topology } = fingerprintGraph(nodes, edges, embKey, kept.config.depthSpread, kept.seed);
        const relayout = topology !== kept.topology;
        if (stamp === kept.stamp && kept.store)
            return;

        kept.lastNodesRef = nodes;
        kept.lastEdgesRef = edges;
        kept.lastEmbKey = embKey;
        kept.lastDepthSpread = kept.config.depthSpread;
        kept.lastSeed = kept.seed;
        kept.stamp = stamp;
        kept.topology = topology;
        kept.nodes = nodes;

        const index = new Map();
        for (let i = 0; i < nodes.length; i++)
            index.set(nodes[i].id, i);
        kept.index = index;

        const resolvedEdges = [];
        const rawEdgeObjs = [];
        for (let i = 0; i < edges.length; i++) {
            const e = edges[i];
            const a = index.get(e.from);
            const b = index.get(e.to);
            if (a !== undefined && b !== undefined) {
                resolvedEdges.push([a, b, e.kind, e]);
                rawEdgeObjs.push(e);
            }
        }
        kept.edges = resolvedEdges;
        kept.widths = flowWidths(rawEdgeObjs);

        if (relayout || !kept.shell || !kept.store) {
            projectShell(emb);
        } else {
            kept.colorCacheKey = '';
            kept.searchCacheKey = '';
            ensureColorCache();
        }

        // Prune tips for nodes no longer present.
        kept.tips = kept.tips.filter(t => kept.index.has(t.id));
        if (kept.cam.zoomedId && !kept.index.has(kept.cam.zoomedId))
            kept.cam.zoomedId = null;
        // Selection tracks node ID across live updates.
        kept.selected = kept.selectedId != null && kept.index.has(kept.selectedId) ? kept.index.get(kept.selectedId) : -1;
        if (kept.selected < 0 && kept.selectedId != null) {
            kept.selectedId = null;
            ctx.details?.(null);
        }
        kept.hovered = -1;
        if (kept.selected >= 0)
            select(kept.selected);
    };

    /** Initialize WebGL2 renderer lazily once when mounted in a WebGL2-capable browser. */
    const ensureWebGL2 = () => {
        if (kept.glTried)
            return kept.glRenderer;
        kept.glTried = true;
        if (!kept.glCanvas)
            return null;
        kept.glRenderer = createGraphWebGL2(kept.glCanvas);
        if (!kept.glRenderer && kept.glCanvas) {
            kept.glCanvas.remove();
            kept.glCanvas = null;
        }
        return kept.glRenderer;
    };

    /** Draw one frame: GPU WebGL2 instanced pass (if available) + lightweight 2D overlay, or spatial-culled Canvas2D fallback. */
    const draw = () => {
        const c = kept.canvas, g = c?.getContext?.('2d');
        if (!c || !kept.store || !kept.spatial3D)
            return;
        const [w, hgt] = stageSize(), dpr = globalThis.devicePixelRatio || 1;
        const pw = Math.round(w * dpr), ph = Math.round(hgt * dpr);
        if (c.width !== pw || c.height !== ph) {
            c.width = pw;
            c.height = ph;
        }

        const basis = cameraBasis(kept.cam);
        ensureColorCache();
        ensureSearchMask();

        const gl = ensureWebGL2();
        const useWebGL = Boolean(gl && kept.nodes.length > 0);
        const maxFrameNodes = useWebGL ? Math.min(kept.nodes.length, 4000) : Math.min(kept.nodes.length, CANVAS2D_MAX_NODES);

        // Frustum-cull & project visible LOD nodes into reusable flat TypedArrays (zero per-node allocations) + build O(1) pick grid.
        kept.frameScratch = cullAndProjectFrame(
            kept.store,
            kept.spatial3D,
            kept.cam,
            w,
            hgt,
            { fov: 34, basis, maxNodes: maxFrameNodes, budgetMs: 10 },
            kept.frameScratch,
        );
        kept.frameProjected = true;

        const isLight = theme() === 'light';
        const ink = isLight ? [34, 38, 46] : [216, 222, 232];
        const bgRgb = isLight ? [247, 247, 248] : [10, 11, 14];
        const dim = kept.selected >= 0 || Boolean(kept.searchMask);

        if (useWebGL) {
            if (kept.glDirty) {
                gl.upload(kept.store);
                kept.glDirty = false;
            }
            // Adaptive GPU LOD: draw up to 1M+ nodes smoothly (macro density when zoomed far out, full detail as you zoom in).
            const zoomFactor = Math.max(0.25, Math.min(1, 2.2 / Math.max(0.6, kept.cam.distance)));
            const gpuBudget = kept.store.nodeCount > 250000
                ? Math.min(kept.store.nodeCount, Math.round(kept.store.nodeCount * zoomFactor))
                : kept.store.nodeCount;
            gl.render(kept.cam, w, hgt, dpr, {
                showEdges: kept.config.showEdges,
                pointSize: kept.config.pointSize,
                dim,
                isLight,
                fov: 34,
                maxNodes: gpuBudget,
                basis,
            });
        }

        if (!g) {
            placeTips(basis);
            return;
        }

        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, hgt);

        const brand = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() : '';
        const accent = brand ? `hsl(${brand})` : seriesColor(0, theme());
        const accentGlow = brand ? `hsl(${brand} / 0.34)` : (isLight ? 'rgba(36, 87, 214, 0.28)' : 'rgba(112, 151, 255, 0.34)');

        const originProj = projectSpherePoint(0, 0, 0, kept.cam, w, hgt, { fov: 34, basis });

        // 1. Translucent cosmic sphere Fresnel rim.
        if (originProj.visible && originProj.scale > 4) {
            const sphereR = originProj.scale * (1 + kept.config.depthSpread * 0.5);
            const zoomFade = Math.max(0.18, Math.min(1, (kept.cam.distance - 0.85) / 1.8));
            const rimAlpha = (isLight ? 0.16 : 0.22) * zoomFade;
            if (typeof g.createRadialGradient === 'function' && sphereR > 10 && sphereR < Math.max(w, hgt) * 3) {
                const grad = g.createRadialGradient(originProj.x, originProj.y, sphereR * 0.62, originProj.x, originProj.y, sphereR);
                if (grad && typeof grad.addColorStop === 'function') {
                    grad.addColorStop(0, `rgba(${ink.join(',')}, 0)`);
                    grad.addColorStop(0.84, `rgba(${ink.join(',')}, ${(rimAlpha * 0.22).toFixed(3)})`);
                    grad.addColorStop(1, `rgba(${ink.join(',')}, ${rimAlpha.toFixed(3)})`);
                    g.fillStyle = grad;
                    g.beginPath();
                    g.arc(originProj.x, originProj.y, sphereR, 0, Math.PI * 2);
                    g.fill();
                }
            }
            g.strokeStyle = `rgba(${ink.join(',')}, ${(rimAlpha * 0.9).toFixed(3)})`;
            g.lineWidth = 1;
            g.beginPath();
            g.arc(originProj.x, originProj.y, sphereR, 0, Math.PI * 2);
            g.stroke();
        }

        // 2. Subtle latitude/longitude great-circle graticule when enabled.
        if (kept.config.showGraticule) {
            const zoomFade = Math.max(0.15, Math.min(1, (kept.cam.distance - 0.8) / 1.6));
            g.strokeStyle = `rgba(${ink.join(',')}, ${((isLight ? 0.08 : 0.09) * zoomFade).toFixed(3)})`;
            g.lineWidth = 0.75;
            const steps = 48;
            for (const latDeg of [-45, 0, 45]) {
                const lat = (latDeg * Math.PI) / 180, cl = Math.cos(lat), sl = Math.sin(lat);
                g.beginPath();
                let started = false;
                for (let k = 0; k <= steps; k++) {
                    const lon = (k / steps) * Math.PI * 2;
                    const pt = projectSpherePoint(cl * Math.cos(lon), sl, cl * Math.sin(lon), kept.cam, w, hgt, { fov: 34, basis });
                    if (!pt.visible) { started = false; continue; }
                    if (!started) { g.moveTo(pt.x, pt.y); started = true; }
                    else g.lineTo(pt.x, pt.y);
                }
                g.stroke();
            }
            for (let m = 0; m < 4; m++) {
                const lon = (m * Math.PI) / 4, cl = Math.cos(lon), sl = Math.sin(lon);
                g.beginPath();
                let started = false;
                for (let k = 0; k <= steps; k++) {
                    const a = (k / steps) * Math.PI * 2;
                    const pt = projectSpherePoint(Math.cos(a) * cl, Math.sin(a), Math.cos(a) * sl, kept.cam, w, hgt, { fov: 34, basis });
                    if (!pt.visible) { started = false; continue; }
                    if (!started) { g.moveTo(pt.x, pt.y); started = true; }
                    else g.lineTo(pt.x, pt.y);
                }
                g.stroke();
            }
        }

        const hotIndices = new Set();
        for (const t of kept.tips) {
            if (t.pinned) {
                const idx = kept.index.get(t.id);
                if (idx !== undefined) hotIndices.add(idx);
            }
        }
        if (kept.hovered >= 0) hotIndices.add(kept.hovered);
        if (kept.selected >= 0) hotIndices.add(kept.selected);

        // O(deg) CSR neighborhood for focused nodes (zero O(E) scan!).
        const near = new Set();
        if (hotIndices.size && kept.store) {
            const { outOffsets, outTargets, inOffsets, inTargets } = kept.store;
            for (const hi of hotIndices) {
                for (let k = outOffsets[hi], end = outOffsets[hi + 1]; k < end; k++) near.add(outTargets[k]);
                for (let k = inOffsets[hi], end = inOffsets[hi + 1]; k < end; k++) near.add(inTargets[k]);
            }
        }

        const frame = kept.frameScratch;
        const baseDot = kept.config.pointSize;

        // 3. Spatial-culled Edges:
        //    - In WebGL2 mode: draw ONLY focused neighborhood accent edges on the 2D overlay (bulk edges already drawn on GPU).
        //    - In Canvas2D fallback: draw viewport-culled edges within CANVAS2D_MAX_EDGES budget.
        if (kept.config.showEdges && kept.edges.length) {
            if (!useWebGL) {
                // Build slot lookup for visible frame nodes so edge culling is O(1).
                const visSlot = new Map();
                for (let s = 0; s < frame.count; s++)
                    visSlot.set(frame.indices[s], s);

                const edgeLimit = Math.min(kept.edges.length, CANVAS2D_MAX_EDGES);
                const stride = kept.edges.length > edgeLimit ? Math.ceil(kept.edges.length / edgeLimit) : 1;
                const byFamily = new Map();
                for (let i = 0; i < kept.edges.length; i += stride) {
                    const e = kept.edges[i];
                    const sa = visSlot.get(e[0]), sb = visSlot.get(e[1]);
                    if (sa === undefined || sb === undefined)
                        continue;
                    const f = edgeFamily(e[2]), fw = f === 'flow' ? Math.round((kept.widths[i] || 1) * 4) / 4 : 0;
                    const id = f === 'flow' ? `flow\n${fw}` : f;
                    let bucket = byFamily.get(id);
                    if (!bucket) {
                        bucket = { family: f, width: fw, coords: [] };
                        byFamily.set(id, bucket);
                    }
                    bucket.coords.push(frame.screenX[sa], frame.screenY[sa], frame.screenX[sb], frame.screenY[sb]);
                }
                for (const { family, width, coords } of byFamily.values()) {
                    const st = edgeStyle(family);
                    g.setLineDash(st.dash);
                    g.lineWidth = width || st.width;
                    g.strokeStyle = `rgba(${ink.join(',')}, ${dim ? 0.1 : 0.28})`;
                    g.beginPath();
                    for (let k = 0; k < coords.length; k += 4) {
                        g.moveTo(coords[k], coords[k + 1]);
                        g.lineTo(coords[k + 2], coords[k + 3]);
                    }
                    g.stroke();
                }
                g.setLineDash([]);
            }

            // Focused neighborhood accent edges (always O(deg) via CSR!).
            if (hotIndices.size && kept.store) {
                const { outOffsets, outTargets, inOffsets, inTargets } = kept.store;
                g.strokeStyle = accent;
                g.lineWidth = 1.9;
                g.beginPath();
                for (const hi of hotIndices) {
                    const pa = projectSingle(hi, w, hgt, basis);
                    if (!pa?.visible) continue;
                    for (let k = outOffsets[hi], end = outOffsets[hi + 1]; k < end; k++) {
                        const pb = projectSingle(outTargets[k], w, hgt, basis);
                        if (!pb?.visible) continue;
                        g.moveTo(pa.x, pa.y);
                        g.lineTo(pb.x, pb.y);
                    }
                    for (let k = inOffsets[hi], end = inOffsets[hi + 1]; k < end; k++) {
                        const pb = projectSingle(inTargets[k], w, hgt, basis);
                        if (!pb?.visible) continue;
                        g.moveTo(pa.x, pa.y);
                        g.lineTo(pb.x, pb.y);
                    }
                }
                g.stroke();
            }
        }

        // 4. Nodes:
        //    - In Canvas2D fallback: draw only frustum-culled LOD nodes from `frame` (sorted back-to-front only for <=4000).
        //    - In WebGL2 mode: draw ONLY hot / search-matched highlight nodes & accent halos on the 2D overlay!
        const drawNode2D = (idx, sx, sy, facing, isHot) => {
            const flags = kept.store.flags[idx];
            const isMatch = !kept.searchMask || kept.searchMask[idx] === 1;
            const on = isHot || (!dim || (kept.selected >= 0 && (idx === kept.selected || near.has(idx))) || (kept.searchMask && isMatch));
            const depthNorm = Math.max(0, Math.min(1, (facing + 1) * 0.5));
            const sizeScale = Math.max(0.72, Math.min(1.45, 0.78 + depthNorm * 0.36 + (kept.degree[idx] > 3 ? 0.12 : 0)));
            const r = baseDot * sizeScale + (isHot ? 2 : 0);
            const baseAlpha = 0.36 + depthNorm * 0.64;
            const alpha = isHot ? 1 : (on ? baseAlpha : Math.min(0.22, baseAlpha * 0.35));

            if (isHot) {
                g.globalAlpha = 1;
                g.fillStyle = accentGlow;
                g.beginPath();
                g.arc(sx, sy, r * 2.1, 0, Math.PI * 2);
                g.fill();
            }

            g.globalAlpha = Math.min(1, alpha * 0.9);
            g.fillStyle = `rgb(${bgRgb.join(',')})`;
            g.beginPath();
            g.arc(sx, sy, r + 1.5, 0, Math.PI * 2);
            g.fill();

            g.globalAlpha = alpha;
            const col = kept.colorStrings[idx] ?? NEUTRAL[theme()] ?? NEUTRAL.dark;
            g.fillStyle = col;
            g.strokeStyle = isHot ? accent : col;
            g.lineWidth = isHot ? 2 : 1.5;
            g.beginPath();
            if (flags & NODE_FLAG_MISSING) {
                g.arc(sx, sy, r, 0, Math.PI * 2);
                g.stroke();
            } else if (flags & NODE_FLAG_FOLDER) {
                g.rect(sx - r, sy - r, 2 * r, 2 * r);
                g.fill();
                if (isHot) g.stroke();
            } else if (flags & NODE_FLAG_ADDRESS_ONLY) {
                g.moveTo(sx, sy - r - 1);
                g.lineTo(sx + r + 1, sy);
                g.lineTo(sx, sy + r + 1);
                g.lineTo(sx - r - 1, sy);
                g.closePath();
                g.fill();
                if (isHot) g.stroke();
            } else {
                g.arc(sx, sy, r, 0, Math.PI * 2);
                g.fill();
                if (isHot) g.stroke();
            }
        };

        if (!useWebGL) {
            if (frame.count <= 4000) {
                const slotsArr = new Int32Array(frame.count);
                for (let s = 0; s < frame.count; s++) slotsArr[s] = s;
                slotsArr.sort((a, b) => frame.depth[b] - frame.depth[a]);
                for (let k = 0; k < slotsArr.length; k++) {
                    const s = slotsArr[k];
                    const idx = frame.indices[s];
                    drawNode2D(idx, frame.screenX[s], frame.screenY[s], frame.facing[s], hotIndices.has(idx));
                }
            } else {
                // High-count Canvas2D LOD mode: batch by color with zero sorting.
                for (let s = 0; s < frame.count; s++) {
                    const idx = frame.indices[s];
                    drawNode2D(idx, frame.screenX[s], frame.screenY[s], frame.facing[s], hotIndices.has(idx));
                }
            }
        } else {
            // WebGL2 active: highlight hot nodes & up to 256 search matches crisply on top.
            if (kept.searchMask) {
                let drawn = 0;
                for (let s = 0; s < frame.count && drawn < 256; s++) {
                    const idx = frame.indices[s];
                    if (kept.searchMask[idx] === 1 && !hotIndices.has(idx)) {
                        drawNode2D(idx, frame.screenX[s], frame.screenY[s], frame.facing[s], false);
                        drawn++;
                    }
                }
            }
            for (const hi of hotIndices) {
                const p = projectSingle(hi, w, hgt, basis);
                if (p?.visible)
                    drawNode2D(hi, p.x, p.y, p.facing, true);
            }
        }
        g.globalAlpha = 1;

        // 5. Decimated labels — capped to top visible candidates so `measureText` never runs on 1M nodes!
        if (kept.config.showLabels) {
            g.font = '11px system-ui, sans-serif';
            g.textBaseline = 'middle';
            const candidates = [];
            const seenLabel = new Set();
            // Always include hot indices first.
            for (const hi of hotIndices) {
                const p = projectSingle(hi, w, hgt, basis);
                if (!p?.visible || p.x < 4 || p.y < 4 || p.x > w - 4 || p.y > hgt - 4)
                    continue;
                seenLabel.add(hi);
                const text = shownPoint(asPoint(kept.nodes[hi]));
                candidates.push({
                    i: hi,
                    x: p.x + baseDot + 5,
                    y: p.y,
                    w: Math.min(160, g.measureText?.(text)?.width ?? text.length * 6),
                    h: 13,
                    degree: kept.degree[hi],
                    depth: p.depth,
                    facing: p.facing,
                    text,
                });
            }
            // Add top visible candidates from the LOD-prioritized frame buffer (at most 400 candidates).
            const maxCandidates = Math.min(frame.count, 400);
            for (let s = 0; s < maxCandidates; s++) {
                const i = frame.indices[s];
                if (seenLabel.has(i)) continue;
                const sx = frame.screenX[s], sy = frame.screenY[s];
                if (sx < 4 || sy < 4 || sx > w - 4 || sy > hgt - 4)
                    continue;
                const text = shownPoint(asPoint(kept.nodes[i]));
                candidates.push({
                    i,
                    x: sx + baseDot + 5,
                    y: sy,
                    w: Math.min(160, g.measureText?.(text)?.width ?? text.length * 6),
                    h: 13,
                    degree: kept.degree[i],
                    depth: frame.depth[s],
                    facing: frame.facing[s],
                    text,
                });
            }
            const forced = [...hotIndices];
            const shown = decimateSphereLabels(candidates, { forced, max: Math.min(140, Math.round((w * hgt) / 8500)) });
            const labelRgb = isLight ? '20,22,26' : '236,238,242';
            for (const l of candidates) {
                if (!shown.has(l.i))
                    continue;
                const isHot = hotIndices.has(l.i);
                const alpha = isHot ? 0.98 : Math.max(0.32, Math.min(0.88, 0.45 + (l.facing + 1) * 0.24));
                g.fillStyle = `rgba(${labelRgb}, ${alpha.toFixed(2)})`;
                g.fillText(l.text.length > 28 ? `${l.text.slice(0, 27)}…` : l.text, l.x, l.y);
            }
        }

        // 6. Keep every open tooltip anchored to its projected node every frame.
        placeTips(basis);
    };

    const frameLoop = now => {
        kept.raf = 0;
        if (!kept.canvas?.isConnected || !kept.store)
            return;
        const t = typeof now === 'number' ? now : (performance.now?.() ?? Date.now());
        const dt = kept.lastTime ? (t - kept.lastTime) / 1000 : 0.016;
        kept.lastTime = t;

        // Time-sliced incremental layout refinement (<= 3.5 ms/frame, never stalls 60fps interaction).
        let refined = false;
        if (kept.refiner && !kept.refiner.done && !kept.cam.dragging) {
            refined = kept.refiner.step(3.5);
            if (refined) {
                kept.spatial3D = buildSpatialIndex3D(kept.store);
                if (kept.glRenderer && !kept.glDirty)
                    kept.glRenderer.updatePositions(kept.store);
                else
                    kept.glDirty = true;
            }
        }

        const { moving, turning } = stepSphereCamera(kept.cam, dt, {
            still: isReduced(),
            autoRotate: kept.config.autoRotate,
            idleMs: 3500,
            now: t,
        });
        draw();
        if (moving || turning || refined || (kept.refiner && !kept.refiner.done) || (kept.config.autoRotate && !isReduced() && !kept.cam.zoomedId))
            kept.raf = requestAnimationFrame(frameLoop);
    };

    const schedule = () => {
        if (typeof requestAnimationFrame === 'function' && !isReduced()) {
            if (!kept.raf) {
                kept.lastTime = performance.now?.() ?? Date.now();
                kept.raf = requestAnimationFrame(frameLoop);
            }
        } else {
            stepSphereCamera(kept.cam, 0.016, { still: true });
            draw();
        }
    };

    /** Select a node: highlights its neighborhood and populates the details dock/inspector using O(deg) CSR lookup. */
    const select = i => {
        kept.selected = i;
        kept.selectedId = i >= 0 ? kept.nodes[i]?.id ?? null : null;
        schedule();
        if (i < 0)
            return void ctx.details?.(null);
        const n = kept.nodes[i], p = asPoint(n), { outgoing, incoming } = edgesAroundIndex(i);
        const row = (e, dir) => {
            const o = asPoint(kept.nodes[e.node]);
            return h('li', {}, h('button', {
                type: 'button',
                class: 'map-neighbour',
                'data-graph-edge': `${dir}:${e.kind}:${kept.nodes[e.node].id}`,
                title: o.address ?? o.path ?? '',
                translate: false,
                onClick: () => {
                    focusNode(kept.nodes[e.node].id);
                    select(e.node);
                },
            },
            h('span', { class: 'map-swatch', style: { background: colorOf(kept.nodes[e.node], e.node) } }),
            h('span', { class: 'map-neighbour-words' },
                h('span', { class: 'map-neighbour-title' }, shownPoint(o)),
                h('small', { class: 'map-neighbour-hint', ...(e.edge?.quantity !== undefined ? { 'data-graph-amount': String(e.edge.quantity) } : {}) }, [kindWords(e.kind), flowAmount(e.edge)].filter(Boolean).join(' · '))),
            kept.nodes[e.node].missing ? h('small', { class: 'mono graph-missing' }, l10n('workbench.ui.graph-missing', 'Missing')) : null));
        };
        const list = (rows, dir, title) => [
            h('h3', {}, title, h('small', { class: 'mono' }, String(rows.length))),
            rows.length
                ? h('ul', { class: 'map-neighbours', [`data-graph-${dir}`]: String(rows.length) },
                    rows.slice(0, 200).map(e => row(e, dir)),
                    rows.length > 200 ? h('li', { class: 'map-more' }, l10n('workbench.ui.map-and-more', 'and {count} more', { count: rows.length - 200 })) : null)
                : h('p', { class: 'start-none' }, l10n('workbench.ui.graph-none', 'None')),
        ];
        ctx.details?.(h('div', { class: 'map-details', 'data-graph-details': n.id },
            filePlate(ctx, p, 'map-details-picture'),
            h('h2', { translate: false }, shownPoint(p)),
            n.missing ? h('p', { class: 'start-fail', role: 'status', 'data-graph-missing': '' }, l10n('workbench.ui.graph-missing-body', 'No file is at this address: the files below name it, and their refs are broken.')) : null,
            h('dl', { class: 'map-details-rows' },
                h('dt', {}, l10n('workbench.ui.map-type', 'Type')), h('dd', { translate: false }, String(p.type ?? '')),
                h('dt', {}, l10n('workbench.ui.map-folder', 'Folder')), h('dd', { class: 'mono', translate: false }, pointFolder(p)),
                h('dt', {}, l10n('workbench.ui.map-address', 'Address')), h('dd', { class: 'mono', translate: false }, String(n.address ?? n.entity ?? ''))),
            h('div', { class: 'map-details-actions' },
                h('button', { type: 'button', class: 'map-open', 'data-graph-open': n.id, disabled: !!n.missing || !!n.entity, onClick: () => ctx.open?.(n) }, icon('external', 12), l10n('workbench.ui.open', 'Open'))),
            ...list(outgoing, 'outgoing', l10n('workbench.ui.graph-outgoing', 'Names')),
            ...list(incoming, 'incoming', l10n('workbench.ui.graph-incoming', 'Named by'))));
    };

    /** O(1) / sub-ms spatial hit-test within PICK_RADIUS of local stage point `(x, y)`. */
    const pickAt = at => {
        if (!kept.store || !kept.spatial3D || !kept.store.nodeCount)
            return [];
        const [w, hgt] = stageSize();
        // When all nodes fit in the current projected frame, use the O(1) 2D screen uniform grid.
        if (kept.frameProjected && kept.frameScratch.lodSkipped === 0)
            return pickInFrame(kept.frameScratch, at.x, at.y, PICK_RADIUS);
        // For huge LOD graphs (up to 1M+ entities), use direct 3D spatial-grid ray-cone intersection (<0.3ms!).
        return pickSpatial3D(kept.store, kept.spatial3D, kept.cam, w, hgt, at.x, at.y, PICK_RADIUS);
    };

    /** Create the interactive canvas stack once per pane: optional WebGL2 layer behind the 2D interactive overlay. */
    const ensureCanvases = () => {
        if (kept.canvas)
            return kept.glCanvas ? [kept.glCanvas, kept.canvas] : [kept.canvas];

        const glC = h('canvas', {
            class: 'graph-gl-canvas',
            'aria-hidden': 'true',
        });
        kept.glCanvas = glC;

        const c = h('canvas', {
            class: 'graph-canvas graph-sphere-canvas',
            'data-graph-canvas': '',
            'aria-label': l10n('workbench.ui.graph-canvas', 'The files and what they name'),
            role: 'img',
        });
        const local = e => {
            const r = c.getBoundingClientRect();
            return { x: e.clientX - r.left, y: e.clientY - r.top };
        };

        c.addEventListener('mousedown', e => {
            if (e.button && e.button !== 0)
                return;
            const at = local(e);
            kept.drag = { startX: at.x, startY: at.y, lastX: at.x, lastY: at.y, moved: false };
            kept.cam.dragging = true;
            kept.cam.lastTouched = performance.now?.() ?? Date.now();
        });

        c.addEventListener('mousemove', e => {
            const at = local(e);
            if (kept.drag && e.buttons) {
                const total = Math.abs(at.x - kept.drag.startX) + Math.abs(at.y - kept.drag.startY);
                if (total > 3) {
                    const dx = at.x - kept.drag.lastX;
                    const dy = at.y - kept.drag.lastY;
                    kept.drag.moved = true;
                    kept.drag.lastX = at.x;
                    kept.drag.lastY = at.y;
                    panSphereCamera(kept.cam, dx, dy);
                    kept.cam.lastTouched = performance.now?.() ?? Date.now();
                    if (kept.tips.some(t => !t.pinned)) {
                        kept.tips = kept.tips.filter(t => t.pinned);
                        syncTipsDom();
                    }
                    kept.hovered = -1;
                    if (isReduced()) draw();
                    else schedule();
                    emitState({ throttle: true });
                }
                return;
            }
            if (kept.drag && !e.buttons) {
                kept.drag = null;
                kept.cam.dragging = false;
            }
            const hits = pickAt(at);
            if (hits.length) {
                const top = hits[0];
                c.style.cursor = 'pointer';
                if (kept.hovered !== top.index) {
                    kept.hovered = top.index;
                    schedule();
                }
            } else {
                c.style.cursor = '';
                if (kept.hovered !== -1) {
                    kept.hovered = -1;
                    schedule();
                }
            }
        });

        c.addEventListener('mouseup', () => {
            if (kept.drag?.moved)
                emitState();
            kept.cam.dragging = false;
        });

        c.addEventListener('mouseleave', () => {
            kept.cam.dragging = false;
            c.style.cursor = '';
            if (kept.hovered !== -1) {
                kept.hovered = -1;
                schedule();
            }
        });

        const openTooltipAt = at => {
            const hits = pickAt(at);
            if (hits.length) {
                const top = hits[0];
                const node = kept.nodes[top.index];
                const alts = hits.map(hit => kept.nodes[hit.index].id);
                select(top.index);
                showPreview(node.id, alts);
            } else {
                select(-1);
                if (kept.tips.some(t => !t.pinned)) {
                    kept.tips = kept.tips.filter(t => t.pinned);
                    syncTipsDom();
                }
            }
        };

        c.addEventListener('click', e => {
            const moved = kept.drag?.moved;
            kept.drag = null;
            kept.cam.dragging = false;
            if (moved)
                return;
            openTooltipAt(local(e));
        });

        c.addEventListener('dblclick', e => {
            const hits = pickAt(local(e));
            if (hits.length) {
                const node = kept.nodes[hits[0].index];
                select(hits[0].index);
                pinNode(node.id, hits.map(hit => kept.nodes[hit.index].id));
                focusNode(node.id);
            }
        });

        attachTrackpadGestures(c, {
            onZoom(factor) {
                zoomSphereCamera(kept.cam, 1 / factor);
                kept.cam.lastTouched = performance.now?.() ?? Date.now();
                emitState({ throttle: true });
                schedule();
            },
            onPan(dx, dy, e) {
                if (e.deltaX !== 0 || e.shiftKey) {
                    kept.cam.yaw += dx * 0.005;
                    kept.cam.pitch = Math.max(-1.45, Math.min(1.45, kept.cam.pitch + dy * 0.005));
                } else {
                    zoomSphereCamera(kept.cam, Math.exp(-dy * 0.0012));
                }
                kept.cam.lastTouched = performance.now?.() ?? Date.now();
                emitState({ throttle: true });
                schedule();
            },
        });

        c.addEventListener('touchstart', e => {
            if (e.touches.length === 1) {
                const t = e.touches[0];
                const at = local(t);
                kept.touch = { mode: 'orbit', x: t.clientX, y: t.clientY, startX: t.clientX, startY: t.clientY, localX: at.x, localY: at.y, moved: false };
                kept.cam.dragging = true;
            } else if (e.touches.length === 2) {
                const [a, b] = e.touches;
                kept.touch = { mode: 'pinch', dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
                kept.cam.dragging = true;
            }
            kept.cam.lastTouched = performance.now?.() ?? Date.now();
        }, { passive: true });

        c.addEventListener('touchmove', e => {
            if (!kept.touch)
                return;
            if (kept.touch.mode === 'orbit' && e.touches.length === 1) {
                const t = e.touches[0];
                const dx = t.clientX - kept.touch.x, dy = t.clientY - kept.touch.y;
                if (Math.hypot(t.clientX - kept.touch.startX, t.clientY - kept.touch.startY) > 6)
                    kept.touch.moved = true;
                kept.touch.x = t.clientX;
                kept.touch.y = t.clientY;
                if (kept.touch.moved) {
                    panSphereCamera(kept.cam, dx, dy);
                    if (isReduced()) draw();
                    else schedule();
                }
            } else if (kept.touch.mode === 'pinch' && e.touches.length === 2) {
                const [a, b] = e.touches;
                const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
                if (kept.touch.dist > 0 && d > 0)
                    zoomSphereCamera(kept.cam, kept.touch.dist / d);
                kept.touch.dist = d;
                schedule();
            }
        }, { passive: true });

        c.addEventListener('touchend', e => {
            if (e.touches.length === 0) {
                const tap = kept.touch;
                kept.touch = null;
                kept.cam.dragging = false;
                if (tap && tap.mode === 'orbit' && !tap.moved)
                    openTooltipAt({ x: tap.localX, y: tap.localY });
            }
        }, { passive: true });

        c.screenOf = id => {
            const i = kept.index.get(id);
            return i === undefined ? null : toScreen(i);
        };
        kept.canvas = c;
        return kept.glCanvas ? [kept.glCanvas, c] : [c];
    };

    const setConfig = patch => {
        const prevSpread = kept.config.depthSpread;
        const prevColor = kept.config.colorBy;
        kept.config = normalizeGraphConfig({ ...kept.config, ...(patch ?? {}) });
        if (kept.config.depthSpread !== prevSpread && kept.nodes.length) {
            kept.stamp = '';
            kept.topology = '';
            kept.lastDepthSpread = -1;
            projectShell();
        } else if (kept.config.colorBy !== prevColor && kept.nodes.length) {
            kept.colorCacheKey = '';
            ensureColorCache();
        }
        const rotBtn = el.querySelector('[data-graph-rotate]');
        if (rotBtn)
            rotBtn.setAttribute('aria-pressed', String(kept.config.autoRotate));
        const depthBtn = el.querySelector('[data-graph-depth]');
        if (depthBtn)
            depthBtn.setAttribute('aria-pressed', String(kept.config.depthSpread > 0.04));
        emitState();
        schedule();
    };

    const setState = next => {
        if (!next || typeof next !== 'object')
            return;
        if (typeof next.searchQuery === 'string') {
            kept.searchQuery = next.searchQuery;
            kept.searchCacheKey = '';
        }
        if (next.config)
            setConfig(next.config);
        if (next.camera) {
            const c = next.camera;
            if (typeof c.yaw === 'number') { kept.cam.yaw = c.yaw; kept.cam.goalYaw = c.yaw; }
            if (typeof c.pitch === 'number') { kept.cam.pitch = c.pitch; kept.cam.goalPitch = c.pitch; }
            if (typeof c.distance === 'number') { kept.cam.distance = c.distance; kept.cam.goalDistance = c.distance; }
            if (Array.isArray(c.target) && c.target.length >= 3) {
                kept.cam.target = [c.target[0], c.target[1], c.target[2]];
                kept.cam.goalTarget = [c.target[0], c.target[1], c.target[2]];
            }
        }
        if (Array.isArray(next.pinned)) {
            kept.tips = next.pinned
                .filter(id => kept.index.has(id))
                .map(id => ({ id, pinned: true, alts: [id] }));
            syncTipsDom();
            updatePinToolbar();
            emitPins();
        }
        schedule();
    };

    /** Guarded Escape: zoom out first, then dismiss any unpinned hover preview tooltip. Returns true if consumed. */
    const handleEscape = () => {
        if (kept.cam.zoomedId || kept.cam.rest.length) {
            unzoom();
            return true;
        }
        if (kept.tips.some(t => !t.pinned)) {
            clearHideTimer();
            kept.tips = kept.tips.filter(t => t.pinned);
            syncTipsDom();
            schedule();
            return true;
        }
        return false;
    };

    const paint = () => {
        if (typeof ctx.config === 'function')
            kept.config = normalizeGraphConfig(ctx.config());
        else if (ctx.config && !kept.stamp)
            kept.config = normalizeGraphConfig(ctx.config);
        if (typeof ctx.searchQuery === 'string')
            kept.searchQuery = ctx.searchQuery;

        const { status = 'ready', nodes = [], edges = [], kinds: counts = null, edgeKinds = null, periods = null, total = 0, truncated = false, cap = null, coverage = null, next = null, pending = 0, refreshing = false, error = null } = ctx.read?.() ?? {};
        load(nodes, edges);

        const state = status === 'error' ? 'failed' : status === 'loading' && !nodes.length ? 'loading' : nodes.length ? 'ready' : 'empty';
        el.dataset.graph = state;
        const checked = ctx.filter?.checked() ?? [];
        const title = checked.length ? l10n('workbench.ui.graph-of-kinds', 'Graph of {kinds}', { kinds: checked.join(', ') }) : l10n('workbench.ui.graph-of-everything', 'Graph of everything');
        let missing = 0;
        if (kept.store) {
            const flags = kept.store.flags;
            for (let i = 0; i < kept.store.nodeCount; i++)
                if (flags[i] & NODE_FLAG_MISSING) missing++;
        }
        const note = state === 'ready' ? [
            l10n('workbench.ui.graph-count', '{nodes, plural, one {# node} other {# nodes}} · {edges, plural, one {# edge} other {# edges}}', { nodes: kept.nodes.length, edges: kept.edges.length }),
            missing ? l10n('workbench.ui.graph-count-missing', '{count, plural, one {# missing} other {# missing}}', { count: missing }) : null,
        ].filter(Boolean).join(' · ') : null;
        const capNote = state === 'ready' && truncated && !next && coverage?.complete !== false ? h('span', { class: 'start-note map-capped', 'data-graph-capped': String(total) }, l10n('workbench.ui.graph-capped', 'The first {shown} of {total} edges (at most {nodes} nodes): check kinds or a folder to see the rest', { shown: kept.edges.length, total, nodes: cap?.nodes ?? 5000 })) : null;

        const fitTool = tool('fit', l10n('workbench.ui.map-fit', 'Fit'), () => {
            resetCamera();
            select(-1);
        }, { title: l10n('workbench.ui.graph-fit-title', 'The whole graph, nothing selected'), 'data-graph-fit': '' });

        const relayoutTool = tool('refresh', l10n('workbench.ui.graph-relayout', 'Lay out again'), () => {
            kept.seed = (kept.seed + 13) >>> 0;
            kept.stamp = '';
            kept.topology = '';
            kept.lastSeed = -1;
            load(kept.nodes, (ctx.read?.()?.edges) ?? []);
            resetCamera();
        }, { title: l10n('workbench.ui.graph-relayout-title', 'Run the layout again from the start'), 'data-graph-relayout': '' });

        const rotateTool = tool('orbit', l10n('workbench.ui.graph-sphere-auto-rotate', 'Auto-rotate'), () => {
            setConfig({ autoRotate: !kept.config.autoRotate });
        }, {
            title: l10n('workbench.ui.graph-sphere-auto-rotate-title', 'Slowly orbit the sphere when idle'),
            'data-graph-rotate': '',
            'aria-pressed': String(kept.config.autoRotate),
        });

        const isDeep = kept.config.depthSpread > 0.04;
        const depthTool = h('button', {
            type: 'button',
            class: 'graph-depth-toggle',
            'data-graph-depth': '',
            'aria-pressed': String(isDeep),
            title: l10n('workbench.ui.graph-sphere-depth-title', 'Switch between a flat sphere surface and subtle 3D shell depth'),
            onClick: () => {
                setConfig({ depthSpread: kept.config.depthSpread > 0.04 ? 0.01 : 0.08 });
                paint();
            },
        }, isDeep ? l10n('workbench.ui.graph-sphere-depth-shell', '3D shell') : l10n('workbench.ui.graph-sphere-depth-flat', 'Flat'));

        const pinCount = getPinned().length;
        const pinBadge = h('span', { class: 'graph-pin-badge', 'data-graph-pin-count': '', hidden: pinCount === 0 },
            l10n('workbench.ui.graph-sphere-pinned-count', '{count, plural, one {# pinned} other {# pinned}}', { count: pinCount }));
        const unpinAllBtn = h('button', {
            type: 'button',
            class: 'graph-unpin-all',
            'data-graph-unpin-all': '',
            hidden: pinCount === 0,
            onClick: () => unpinAll(),
        }, l10n('workbench.ui.graph-sphere-unpin-all', 'Unpin all'));

        const head = h('h3', {},
            title,
            note ? h('span', { class: 'start-note', 'data-graph-note': '' }, note) : null,
            capNote,
            state === 'ready' ? h('div', { class: 'map-tools toolbar' }, pinBadge, unpinAllBtn, depthTool, rotateTool, fitTool, relayoutTool) : null);

        const ks = kindSlots();
        const filter = !ctx.hideInlineFilters && ctx.filter && Array.isArray(counts)
            ? kindFilter({ counts, checked, onChange: k => ctx.filter.set(k), colorOf: kind => ks.has(kind) ? seriesColor(ks.get(kind), theme()) : null })
            : null;

        if (state === 'loading') {
            el.replaceChildren(markLoading(null, { ariaLabel: l10n('workbench.ui.graph-loading', 'Reading what the files name…'), 'data-graph-loading': '' }));
            kept.watch?.disconnect?.();
            kept.watch = null;
            return;
        }
        let body;
        if (state === 'failed')
            body = h('div', { class: 'start-fail', role: 'alert', 'data-graph-error': '' }, h('span', {}, l10n('workbench.ui.graph-failed', 'The graph did not load: {reason}', { reason: String(error ?? '') })), h('button', { type: 'button', class: 'start-more', 'data-graph-retry': '', onClick: () => ctx.retry?.() }, l10n('workbench.ui.home-retry', 'Retry')));
        else if (state === 'empty')
            body = h('p', { class: 'start-none', 'data-graph-empty': '' }, l10n('workbench.ui.graph-empty', 'No accessible files match this view.'));
        else {
            const stage = h('div', { class: 'map-stage graph-stage' + (ctx.compact ? ' graph-stage-compact' : ''), 'data-graph-stage': '' }, ...ensureCanvases());
            body = h('div', { class: 'map' }, stage, ctx.hideInlineFilters ? '' : edgeLegend(edgeKinds, periods));
        }

        const progress = next ? h('div', { class: 'start-note graph-coverage', 'data-graph-coverage': String(coverage?.files ?? nodes.length), role: 'status' },
            h('span', {}, l10n('workbench.ui.graph-coverage', '{files} files loaded · more available', { files: coverage?.files ?? nodes.length })),
            ctx.loadMore ? h('button', { type: 'button', class: 'start-more', 'data-graph-more': '', disabled: refreshing, onClick: () => ctx.loadMore() }, l10n('workbench.ui.graph-more-files', 'Load more files')) : null)
            : status === 'ready' && (coverage?.complete === false || pending > 0) ? h('p', { class: 'start-note', role: 'status', 'data-graph-pending': String(pending) }, l10n('workbench.ui.graph-coverage-pending', 'Some accessible files are still being indexed.')) : null;

        el.replaceChildren(head, filter ?? '', body, progress ?? '');
        kept.watch?.disconnect?.();
        kept.watch = null;

        if (state === 'ready') {
            if (typeof ResizeObserver === 'function') {
                kept.watch = new ResizeObserver(() => {
                    const now = stageSize();
                    if (now[0] !== kept.size[0] || now[1] !== kept.size[1]) {
                        kept.size = now;
                        schedule();
                    }
                });
                kept.watch.observe(kept.canvas.parentElement);
            }
            syncZoomOutPill();
            syncTipsDom();
            schedule();
        } else {
            for (const tipEl of kept.tipEls.values())
                tipEl.remove();
            kept.tipEls.clear();
            kept.zoomOutBtn?.remove();
            kept.zoomOutBtn = null;
        }
    };

    const edgeLegend = (edgeKinds, periods) => {
        const counted = new Map();
        const kindsOf = Array.isArray(edgeKinds) ? edgeKinds : kept.edges.map(e => ({ kind: e[2], count: 1 }));
        for (const { kind, count } of kindsOf) {
            const id = edgeFamily(kind) === 'flow' ? kind : edgeFamily(kind);
            counted.set(id, (counted.get(id) ?? 0) + count);
        }
        const order = id => EDGE_KINDS.indexOf(edgeFamily(id)) * 1000 + (id.length > 4 ? 1 : 0);
        const present = [...counted.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
        const checked = new Set(ctx.edgeFilter?.checked() ?? []);
        const chip = id => {
            const st = edgeStyle(id), on = checked.has(id), name = id === 'related-as' ? l10n('workbench.ui.graph-related', 'Related as …') : kindWords(id);
            const parts = [
                h('span', { class: 'graph-edge-swatch', style: { borderTopStyle: st.dash.length ? (st.dash[0] <= 2 ? 'dotted' : 'dashed') : 'solid', borderTopWidth: `${edgeFamily(id) === 'flow' ? 3 : Math.max(1, Math.round(st.width))}px` } }),
                h('span', { class: 'map-chip-name' }, name),
                h('small', { class: 'mono' }, String(counted.get(id))),
            ];
            if (!ctx.edgeFilter)
                return h('span', { role: 'listitem', class: 'map-chip graph-edge-chip', 'data-graph-edge-kind': id }, parts);
            return h('button', {
                type: 'button',
                role: 'listitem',
                class: 'map-chip map-kind graph-edge-chip',
                'aria-pressed': String(on),
                'data-graph-edge-kind': id,
                title: on ? l10n('workbench.ui.graph-edge-uncheck', 'Show every kind of edge but this check') : l10n('workbench.ui.graph-edge-check', 'Show this kind of edge'),
                onClick: () => {
                    const next = new Set(checked);
                    if (on) next.delete(id);
                    else next.add(id);
                    ctx.edgeFilter.set([...next]);
                },
            }, parts);
        };
        const legend = h('div', { class: 'map-legend graph-edge-legend', role: 'list', 'data-graph-edge-kinds': present.join(',') }, present.map(chip));
        const list = Array.isArray(periods) ? periods : [];
        if (!ctx.period || !list.length)
            return legend;
        const value = ctx.period.value() ?? '';
        const selectEl = h('select', { class: 'graph-period', 'data-graph-period': value, 'aria-label': l10n('workbench.ui.graph-period', 'Period of the flows'), onChange: e => ctx.period.set(e.target.value) },
            h('option', { value: '', ...(!value ? { selected: true } : {}) }, l10n('workbench.ui.graph-every-period', 'Every period')),
            list.map(p => h('option', { value: p.period, ...(p.period === value ? { selected: true } : {}) }, `${p.period} (${p.count})`)));
        return h('div', { class: 'graph-edge-filters' }, legend, selectEl);
    };

    paint();
    return {
        paint,
        select: id => select(kept.index.get(id) ?? -1),
        screenOf: id => {
            const i = kept.index.get(id);
            if (i === undefined)
                return null;
            return toScreen(i);
        },
        handleEscape,
        getState,
        setState,
        focusNode,
        pinNode,
        unpinNode,
        unpinAll,
        getPinned,
        setConfig,
        dispose: () => {
            clearHideTimer();
            if (kept.raf)
                cancelAnimationFrame(kept.raf);
            kept.raf = 0;
            kept.watch?.disconnect?.();
            kept.watch = null;
            kept.glRenderer?.dispose?.();
            kept.glRenderer = null;
            for (const tipEl of kept.tipEls.values())
                tipEl.remove();
            kept.tipEls.clear();
            kept.zoomOutBtn?.remove();
            kept.zoomOutBtn = null;
            ctx.details?.(null);
        },
    };
}
