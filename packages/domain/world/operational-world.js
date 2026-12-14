/**
 * PERSISTENT MULTI-ZONE OPERATIONAL WORLD ENGINE
 * (`core/packages/domain/world/operational-world.js`)
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies, deterministic, SI units.
 *
 * Composes CommandAGI's:
 *   - `SocialCognitionEngine` & `SpatialSpeechBus` (`./social-speech.js`) for physically propagated,
 *     SNR-gated bidirectional spatial speech and strictly epistemically isolated colleagues.
 *   - `DeviceLifecycleTracker` (`./device-lifecycle.js`) for persistent hardware & biological wear,
 *     degradation, and passive recovery across shifts.
 *
 * Capabilities:
 *   1. Multi-zone connected workplace graph (`office_bay`, `meeting_room`, `warehouse_aisle`,
 *      `loading_dock`, `wet_lab`, `datacenter_aisle`, `residence`) with Dijkstra shortest-path
 *      distances, door states, and physical inter-zone acoustic/visual occlusion.
 *   2. Persistent object inventory (`sku`, `zone`, `quantity`, `expectedQuantity`, `holder`,
 *      `condition`), zone transfers, pickup/dropoff custody, and stock discrepancy detection.
 *   3. Work orders (`id`, `kind`, `status`, `assignee`, `verificationSpec`) with objective
 *      state-grounded verification.
 *   4. Persistent digital workspace state (`repos`, `pullRequests`, `slackMessages`, `issues`).
 *   5. Autonomous background world evolution (`step(dt)`) advancing colleague routines, timed
 *      inter-zone transits, scheduled shipments/order arrivals, PR reviews, and lifecycle recovery
 *      even when no evaluated robot acts.
 *   6. Factory helpers: `createSoftwareTeamWorld({ seed })` and `createWarehouseLogisticsWorld({ seed })`.
 *   7. Plain-data deterministic `.save()` / `.load(state)` and `.fork()` for checkpoints and
 *      counterfactual world branching.
 */

import { SpatialSpeechBus, SocialCognitionEngine, FLOOR_STATES } from './social-speech.js';
import { DeviceLifecycleTracker } from './device-lifecycle.js';

const clamp = (x, lo, hi) => (Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : lo);
const round3 = x => Math.round(x * 1000) / 1000;
const round4 = x => Math.round(x * 10000) / 10000;
const finite = x => typeof x === 'number' && Number.isFinite(x);

function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(deepClone);
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = deepClone(val);
    return out;
}

/** Deterministic stateful Mulberry32 PRNG whose exact u32 state can be saved & restored. */
class StatefulRng {
    constructor(seed = 42) {
        this.state = (Number(seed) >>> 0) || 1;
    }

    next() {
        let t = (this.state = (this.state + 0x6D2B79F5) >>> 0);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    save() {
        return this.state >>> 0;
    }

    load(s) {
        this.state = (Number(s) >>> 0) || 1;
    }
}

function edgeKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function shortHash(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

// ============================================================================
// Default Multi-Zone Facility Topology
// ============================================================================

export const DEFAULT_ZONES = Object.freeze([
    Object.freeze({
        id: 'office_bay',
        label: 'Office Bay',
        center: Object.freeze([0.0, 0.0, 0.0]),
        bounds: Object.freeze({ min: Object.freeze([-6, -4, 0]), max: Object.freeze([6, 4, 3.2]) }),
        ambientNoiseRms: 0.0020,
        temperatureC: 22.0,
    }),
    Object.freeze({
        id: 'meeting_room',
        label: 'Meeting Room',
        center: Object.freeze([9.0, 0.0, 0.0]),
        bounds: Object.freeze({ min: Object.freeze([6, -4, 0]), max: Object.freeze([12, 4, 3.2]) }),
        ambientNoiseRms: 0.0014,
        temperatureC: 21.5,
    }),
    Object.freeze({
        id: 'warehouse_aisle',
        label: 'Warehouse Aisle',
        center: Object.freeze([0.0, 14.0, 0.0]),
        bounds: Object.freeze({ min: Object.freeze([-8, 8, 0]), max: Object.freeze([8, 22, 7.5]) }),
        ambientNoiseRms: 0.0065,
        temperatureC: 19.0,
    }),
    Object.freeze({
        id: 'loading_dock',
        label: 'Loading Dock',
        center: Object.freeze([0.0, 27.0, 0.0]),
        bounds: Object.freeze({ min: Object.freeze([-8, 22, 0]), max: Object.freeze([8, 32, 7.5]) }),
        ambientNoiseRms: 0.0095,
        temperatureC: 16.5,
    }),
    Object.freeze({
        id: 'wet_lab',
        label: 'Wet Lab',
        center: Object.freeze([-10.5, 0.0, 0.0]),
        bounds: Object.freeze({ min: Object.freeze([-15, -4, 0]), max: Object.freeze([-6, 4, 3.2]) }),
        ambientNoiseRms: 0.0032,
        temperatureC: 20.5,
    }),
    Object.freeze({
        id: 'datacenter_aisle',
        label: 'Datacenter Aisle',
        center: Object.freeze([-11.5, 14.0, 0.0]),
        bounds: Object.freeze({ min: Object.freeze([-15, 8, 0]), max: Object.freeze([-8, 22, 4.0]) }),
        ambientNoiseRms: 0.0110,
        temperatureC: 18.0,
    }),
    Object.freeze({
        id: 'residence',
        label: 'Residence',
        center: Object.freeze([17.0, 0.0, 0.0]),
        bounds: Object.freeze({ min: Object.freeze([12, -5, 0]), max: Object.freeze([22, 5, 3.0]) }),
        ambientNoiseRms: 0.0012,
        temperatureC: 22.5,
    }),
]);

export const DEFAULT_ZONE_EDGES = Object.freeze([
    Object.freeze({ from: 'office_bay', to: 'meeting_room', distanceM: 9.0, occlusion: 0.45, closedOcclusion: 0.88, doorOpen: true }),
    Object.freeze({ from: 'office_bay', to: 'wet_lab', distanceM: 10.5, occlusion: 0.72, closedOcclusion: 0.94, doorOpen: true }),
    Object.freeze({ from: 'office_bay', to: 'warehouse_aisle', distanceM: 14.0, occlusion: 0.78, closedOcclusion: 0.96, doorOpen: true }),
    Object.freeze({ from: 'warehouse_aisle', to: 'loading_dock', distanceM: 13.0, occlusion: 0.35, closedOcclusion: 0.85, doorOpen: true }),
    Object.freeze({ from: 'warehouse_aisle', to: 'datacenter_aisle', distanceM: 11.5, occlusion: 0.84, closedOcclusion: 0.96, doorOpen: true }),
    Object.freeze({ from: 'wet_lab', to: 'datacenter_aisle', distanceM: 14.0, occlusion: 0.82, closedOcclusion: 0.95, doorOpen: true }),
    Object.freeze({ from: 'meeting_room', to: 'residence', distanceM: 8.5, occlusion: 0.85, closedOcclusion: 0.97, doorOpen: false }),
]);

export const ORDER_STATUSES = Object.freeze([
    'open',
    'assigned',
    'in_progress',
    'in_review',
    'completed',
    'blocked',
    'cancelled',
]);

export const ITEM_CONDITIONS = Object.freeze(['good', 'damaged', 'quarantined', 'consumed']);

// ============================================================================
// PersistentOperationalWorld
// ============================================================================

export class PersistentOperationalWorld {
    constructor(options = {}) {
        this.name = options.name ?? 'operational-world';
        this.seed = options.seed ?? 42;
        this.rng = new StatefulRng(this.seed);
        this.time = finite(options.startTime) ? options.startTime : 0.0;
        this.stepCount = 0;
        this.nextSeq = 1;

        this.zones = new Map();
        this.edges = new Map(); // edgeKey(a,b) -> edge object

        this.agentLocations = new Map(); // agentId -> { zone, position, forward, activity, routine, routineIdx, routineElapsedS, transit, spokenOnce }
        this.inventory = new Map(); // itemId -> inventory record
        this.orders = new Map(); // orderId -> work order record

        this.digital = {
            repos: {},
            pullRequests: [],
            slackMessages: [],
            issues: [],
        };

        this.scheduledEvents = [];
        this.eventLog = [];
        this.maxEventLog = Math.max(64, options.maxEventLog ?? 512);

        this.speechBus = options.speechBus ?? new SpatialSpeechBus({
            sampleRate: options.sampleRate ?? 16000,
            seed: this.seed ^ 0x51A3,
            startTime: this.time,
        });
        this.social = options.social ?? new SocialCognitionEngine({
            speechBus: this.speechBus,
            startTime: this.time,
        });
        this.lifecycle = options.lifecycle ?? new DeviceLifecycleTracker();

        // Bind physical inter-zone acoustic occlusion directly into SpatialSpeechBus
        this._bindSpeechOcclusion();

        if (options.useDefaultZones !== false) {
            for (const z of DEFAULT_ZONES) this.addZone(z);
            for (const e of DEFAULT_ZONE_EDGES) this.connectZones(e.from, e.to, e);
        }
        if (Array.isArray(options.zones)) {
            for (const z of options.zones) this.addZone(z);
        }
        if (Array.isArray(options.edges)) {
            for (const e of options.edges) this.connectZones(e.from, e.to, e);
        }
    }

    _nextId(prefix) {
        return `${prefix}-${this.nextSeq++}`;
    }

    _log(kind, detail = {}) {
        const entry = {
            seq: this.nextSeq++,
            t: round4(this.time),
            kind,
            ...deepClone(detail),
        };
        this.eventLog.push(entry);
        if (this.eventLog.length > this.maxEventLog) {
            this.eventLog.shift();
        }
        return entry;
    }

    _bindSpeechOcclusion() {
        this.speechBus.occlusionResolver = (srcPos, dstPos, srcId, dstId) => {
            const zSrc = (srcId && this.agentLocations.get(srcId)?.zone) || this.zoneAtPosition(srcPos);
            const zDst = (dstId && this.agentLocations.get(dstId)?.zone) || this.zoneAtPosition(dstPos);
            if (!zSrc || !zDst || zSrc === zDst) return 0.0;
            return this.zoneOcclusion(zSrc, zDst);
        };
    }

    // ------------------------------------------------------------------------
    // Zone Graph & Physical Distance / Occlusion
    // ------------------------------------------------------------------------

    addZone(spec) {
        if (!spec || typeof spec.id !== 'string' || !spec.id) {
            throw new Error('addZone requires a zone object with non-empty string id');
        }
        const center = Array.isArray(spec.center) && spec.center.length === 3
            ? [Number(spec.center[0]), Number(spec.center[1]), Number(spec.center[2])]
            : [0, 0, 0];
        const bounds = spec.bounds
            ? { min: [...spec.bounds.min], max: [...spec.bounds.max] }
            : {
                min: [center[0] - 4, center[1] - 4, 0],
                max: [center[0] + 4, center[1] + 4, 3.2],
            };
        const zone = {
            id: spec.id,
            label: spec.label ?? spec.id,
            center,
            bounds,
            ambientNoiseRms: Math.max(0, Number(spec.ambientNoiseRms ?? 0.002)),
            temperatureC: Number(spec.temperatureC ?? 21.5),
            metadata: deepClone(spec.metadata ?? {}),
        };
        this.zones.set(zone.id, zone);
        return zone;
    }

    connectZones(zoneA, zoneB, { distanceM = null, occlusion = 0.5, closedOcclusion = 0.92, doorOpen = true } = {}) {
        if (!this.zones.has(zoneA) || !this.zones.has(zoneB)) {
            throw new Error(`connectZones requires existing zones (got "${zoneA}", "${zoneB}")`);
        }
        if (zoneA === zoneB) return null;
        const za = this.zones.get(zoneA);
        const zb = this.zones.get(zoneB);
        const euclid = Math.hypot(
            zb.center[0] - za.center[0],
            zb.center[1] - za.center[1],
            zb.center[2] - za.center[2]
        );
        const dist = finite(distanceM) && distanceM > 0 ? distanceM : Math.max(1.0, round3(euclid));
        const edge = {
            from: zoneA < zoneB ? zoneA : zoneB,
            to: zoneA < zoneB ? zoneB : zoneA,
            distanceM: round3(dist),
            occlusion: clamp(occlusion, 0, 1),
            closedOcclusion: clamp(closedOcclusion, clamp(occlusion, 0, 1), 1),
            doorOpen: Boolean(doorOpen),
        };
        this.edges.set(edgeKey(zoneA, zoneB), edge);
        return edge;
    }

    setDoorState(zoneA, zoneB, doorOpen) {
        const edge = this.edges.get(edgeKey(zoneA, zoneB));
        if (!edge) throw new Error(`No zone edge between "${zoneA}" and "${zoneB}"`);
        edge.doorOpen = Boolean(doorOpen);
        this._log('door_state', { from: edge.from, to: edge.to, doorOpen: edge.doorOpen });
        return edge;
    }

    zoneAtPosition(pos) {
        if (!Array.isArray(pos) || pos.length < 2) return null;
        const [x, y] = pos;
        for (const z of this.zones.values()) {
            const { min, max } = z.bounds;
            if (x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1]) {
                return z.id;
            }
        }
        // Nearest zone center fallback
        let bestId = null;
        let bestD = Infinity;
        for (const z of this.zones.values()) {
            const d = Math.hypot(x - z.center[0], y - z.center[1]);
            if (d < bestD) {
                bestD = d;
                bestId = z.id;
            }
        }
        return bestId;
    }

    _neighborsOf(zoneId) {
        const out = [];
        for (const e of this.edges.values()) {
            if (e.from === zoneId) out.push({ to: e.to, edge: e });
            else if (e.to === zoneId) out.push({ to: e.from, edge: e });
        }
        return out;
    }

    /**
     * Dijkstra shortest traversal path between two zones.
     * Returns `{ reachable, path, distanceM, occlusion }`.
     */
    shortestPath(fromZone, toZone) {
        if (!this.zones.has(fromZone) || !this.zones.has(toZone)) {
            return { reachable: false, path: [], distanceM: Infinity, occlusion: 1.0 };
        }
        if (fromZone === toZone) {
            return { reachable: true, path: [fromZone], distanceM: 0.0, occlusion: 0.0 };
        }

        const dist = new Map([[fromZone, 0]]);
        const prev = new Map();
        const unvisited = new Set(this.zones.keys());

        while (unvisited.size > 0) {
            let cur = null;
            let best = Infinity;
            for (const id of unvisited) {
                const d = dist.get(id) ?? Infinity;
                if (d < best) {
                    best = d;
                    cur = id;
                }
            }
            if (cur === null || !Number.isFinite(best)) break;
            unvisited.delete(cur);
            if (cur === toZone) break;

            for (const { to, edge } of this._neighborsOf(cur)) {
                if (!unvisited.has(to)) continue;
                const cand = best + edge.distanceM;
                if (cand < (dist.get(to) ?? Infinity)) {
                    dist.set(to, cand);
                    prev.set(to, { node: cur, edge });
                }
            }
        }

        if (!prev.has(toZone)) {
            return { reachable: false, path: [], distanceM: Infinity, occlusion: 1.0 };
        }

        const path = [];
        let transmission = 1.0;
        let cur = toZone;
        while (cur !== undefined) {
            path.push(cur);
            const step = prev.get(cur);
            if (!step) break;
            const effOcc = step.edge.doorOpen ? step.edge.occlusion : step.edge.closedOcclusion;
            transmission *= (1.0 - effOcc);
            cur = step.node;
        }
        path.reverse();

        return {
            reachable: true,
            path,
            distanceM: round3(dist.get(toZone)),
            occlusion: round4(clamp(1.0 - transmission, 0, 1)),
        };
    }

    zoneDistance(zoneA, zoneB) {
        return this.shortestPath(zoneA, zoneB).distanceM;
    }

    zoneOcclusion(zoneA, zoneB) {
        return this.shortestPath(zoneA, zoneB).occlusion;
    }

    // ------------------------------------------------------------------------
    // Agents, Spatial Placement, Speech & Epistemically Isolated Observation
    // ------------------------------------------------------------------------

    registerAgent(agentId, config = {}) {
        const zone = config.zone ?? 'office_bay';
        if (!this.zones.has(zone)) {
            throw new Error(`registerAgent("${agentId}"): unknown zone "${zone}"`);
        }
        const z = this.zones.get(zone);
        const defaultPos = [z.center[0], z.center[1], config.kind === 'robot' ? 1.35 : 1.62];
        const position = Array.isArray(config.position) && config.position.length === 3
            ? [...config.position]
            : defaultPos;
        const forward = Array.isArray(config.forward) && config.forward.length === 3
            ? [...config.forward]
            : [1, 0, 0];

        const socialAgent = this.social.registerAgent(agentId, config);
        const lifecycleKind = config.lifecycleKind ?? (socialAgent.kind === 'robot' ? 'mechanical' : 'biological');
        this.lifecycle.ensure(agentId, lifecycleKind);

        const loc = {
            zone,
            position,
            forward,
            activity: config.activity ?? 'idle',
            speedMps: Math.max(0.2, Number(config.speedMps ?? 1.25)),
            routine: Array.isArray(config.routine) ? deepClone(config.routine) : [],
            routineIdx: 0,
            routineElapsedS: 0,
            routineLoop: config.routineLoop !== false,
            transit: null,
            spokenOnce: [],
        };
        this.agentLocations.set(agentId, loc);
        return { agent: socialAgent, location: loc };
    }

    getAgentLocation(agentId) {
        const loc = this.agentLocations.get(agentId);
        if (!loc) return null;
        return {
            zone: loc.zone,
            position: [...loc.position],
            forward: [...loc.forward],
            activity: loc.activity,
            transit: loc.transit ? deepClone(loc.transit) : null,
        };
    }

    moveAgentToZone(agentId, targetZone, { position = null, forward = null, instant = false } = {}) {
        const loc = this.agentLocations.get(agentId);
        if (!loc) throw new Error(`Unknown agent "${agentId}"`);
        if (!this.zones.has(targetZone)) throw new Error(`Unknown target zone "${targetZone}"`);

        const sp = this.shortestPath(loc.zone, targetZone);
        if (!sp.reachable) {
            throw new Error(`Zone "${targetZone}" is unreachable from "${loc.zone}"`);
        }

        const z = this.zones.get(targetZone);
        const destPos = Array.isArray(position) && position.length === 3
            ? [...position]
            : [z.center[0], z.center[1], loc.position[2]];

        if (instant || sp.distanceM === 0) {
            const prevZone = loc.zone;
            loc.zone = targetZone;
            loc.position = destPos;
            if (Array.isArray(forward) && forward.length === 3) loc.forward = [...forward];
            loc.transit = null;
            if (prevZone !== targetZone) {
                this._log('agent_moved', { agentId, fromZone: prevZone, toZone: targetZone, instant: true });
            }
            return { arrived: true, zone: targetZone, distanceM: sp.distanceM };
        }

        const travelDurationS = Math.max(0.5, sp.distanceM / loc.speedMps);
        loc.transit = {
            fromZone: loc.zone,
            toZone: targetZone,
            path: sp.path,
            startPos: [...loc.position],
            destPos,
            destForward: Array.isArray(forward) && forward.length === 3 ? [...forward] : null,
            distanceM: sp.distanceM,
            elapsedS: 0,
            durationS: round3(travelDurationS),
        };
        loc.activity = `walking_to_${targetZone}`;
        this._log('agent_transit_started', { agentId, fromZone: loc.zone, toZone: targetZone, durationS: loc.transit.durationS });
        return { arrived: false, zone: loc.zone, targetZone, durationS: loc.transit.durationS };
    }

    speak(agentId, { text, to = 'all', t = null } = {}) {
        const loc = this.agentLocations.get(agentId);
        if (!loc) throw new Error(`Unknown agent "${agentId}"`);
        const utt = this.social.speak(agentId, {
            text,
            position: loc.position,
            forward: loc.forward,
            to,
            t: finite(t) ? t : this.time,
        });
        this._log('speech', {
            utteranceId: utt.id,
            speakerId: agentId,
            to,
            zone: loc.zone,
            text: utt.text,
        });
        return utt;
    }

    _buildWorldSnapshotFor(agentId) {
        const myLoc = this.agentLocations.get(agentId);
        const myZone = myLoc ? this.zones.get(myLoc.zone) : null;
        const agentsMap = {};
        for (const [id, loc] of this.agentLocations.entries()) {
            agentsMap[id] = {
                position: [...loc.position],
                forward: [...loc.forward],
                activity: loc.activity,
                zone: loc.zone,
            };
        }
        const visibleObjects = [];
        for (const item of this.inventory.values()) {
            if (myLoc && item.zone !== myLoc.zone) continue;
            const z = this.zones.get(item.zone);
            visibleObjects.push({
                id: item.id,
                kind: 'inventory_item',
                label: item.label,
                position: z ? [z.center[0], z.center[1], 0.9] : [0, 0, 0.9],
                state: {
                    sku: item.sku,
                    zone: item.zone,
                    quantity: item.quantity,
                    holder: item.holder,
                    condition: item.condition,
                },
            });
        }
        return {
            t: this.time,
            speechBus: this.speechBus,
            noiseFloorRms: myZone?.ambientNoiseRms ?? this.speechBus.ambientNoiseRms,
            agents: agentsMap,
            objects: visibleObjects,
            lineOfSightResolver: (_srcPos, _dstPos, srcId, dstId) => {
                const zA = this.agentLocations.get(srcId)?.zone;
                const zB = this.agentLocations.get(dstId)?.zone ?? this.inventory.get(dstId)?.zone;
                if (!zA || !zB) return true;
                if (zA === zB) return true;
                return this.zoneOcclusion(zA, zB) < 0.4;
            },
        };
    }

    /**
     * Strictly epistemically isolated observation for `agentId`.
     * NEVER exposes any other agent's private beliefs, private goals, working memory, or secrets.
     */
    observeFor(agentId, options = {}) {
        const loc = this.agentLocations.get(agentId);
        if (!loc) throw new Error(`Unknown agent "${agentId}"`);
        const snapshot = { ...this._buildWorldSnapshotFor(agentId), ...options };
        const socialObs = this.social.observeFor(agentId, snapshot);

        const localInventory = this.getInventory({ zone: loc.zone }).map(item => ({
            id: item.id,
            sku: item.sku,
            label: item.label,
            zone: item.zone,
            quantity: item.quantity,
            holder: item.holder,
            condition: item.condition,
        }));
        const myOrders = [...this.orders.values()]
            .filter(o => o.assignee === agentId || o.assignee === null)
            .map(o => ({
                id: o.id,
                kind: o.kind,
                title: o.title,
                status: o.status,
                zone: o.zone,
                assignee: o.assignee,
                priority: o.priority,
            }));

        return {
            ...socialObs,
            zone: loc.zone,
            activity: loc.activity,
            localInventory,
            assignedOrders: myOrders,
            lifecycle: this.lifecycle.get(agentId),
            digitalSummary: {
                openIssues: this.digital.issues.filter(i => i.status !== 'closed').length,
                openPullRequests: this.digital.pullRequests.filter(p => p.status === 'open' || p.status === 'changes_requested').length,
                recentSlack: this.digital.slackMessages.slice(-8).map(m => ({ ...m })),
            },
        };
    }

    decideFor(agentId, options = {}) {
        const snapshot = { ...this._buildWorldSnapshotFor(agentId), ...options };
        return this.social.decideFor(agentId, snapshot);
    }

    async decideForAsync(agentId, options = {}) {
        const snapshot = { ...this._buildWorldSnapshotFor(agentId), ...options };
        return this.social.decideForAsync(agentId, snapshot);
    }

    // ------------------------------------------------------------------------
    // Persistent Object Inventory & Stock Discrepancies
    // ------------------------------------------------------------------------

    upsertInventory(item) {
        if (!item || typeof item.sku !== 'string' || !item.sku) {
            throw new Error('upsertInventory requires a non-empty string sku');
        }
        const zone = item.zone ?? 'warehouse_aisle';
        if (!this.zones.has(zone)) {
            throw new Error(`upsertInventory: unknown zone "${zone}"`);
        }
        const condition = ITEM_CONDITIONS.includes(item.condition) ? item.condition : 'good';
        const id = item.id ?? `${item.sku}@${zone}`;
        const qty = Math.max(0, Math.round(Number(item.quantity ?? 0)));
        const expQty = item.expectedQuantity !== undefined && item.expectedQuantity !== null
            ? Math.max(0, Math.round(Number(item.expectedQuantity)))
            : qty;
        const rec = {
            id,
            sku: item.sku,
            label: item.label ?? item.sku,
            zone,
            quantity: qty,
            expectedQuantity: expQty,
            holder: item.holder ?? null,
            condition,
            metadata: deepClone(item.metadata ?? {}),
        };
        this.inventory.set(id, rec);
        return deepClone(rec);
    }

    getInventory({ sku = null, zone = null, holder = undefined, condition = null } = {}) {
        const out = [];
        for (const item of this.inventory.values()) {
            if (sku !== null && item.sku !== sku) continue;
            if (zone !== null && item.zone !== zone) continue;
            if (holder !== undefined && item.holder !== holder) continue;
            if (condition !== null && item.condition !== condition) continue;
            out.push(deepClone(item));
        }
        return out;
    }

    transferInventory({ itemId = null, sku = null, fromZone, toZone, quantity = 1, byAgentId = null, holder = null }) {
        const qty = Math.max(1, Math.round(Number(quantity)));
        if (!this.zones.has(fromZone) || !this.zones.has(toZone)) {
            throw new Error(`transferInventory: invalid zones "${fromZone}" -> "${toZone}"`);
        }
        const sp = this.shortestPath(fromZone, toZone);
        if (!sp.reachable) {
            throw new Error(`transferInventory: "${toZone}" unreachable from "${fromZone}"`);
        }

        let src = itemId ? this.inventory.get(itemId) : null;
        if (!src && sku) {
            src = [...this.inventory.values()].find(it => it.sku === sku && it.zone === fromZone && it.quantity >= qty) ?? null;
        }
        if (!src || src.zone !== fromZone) {
            throw new Error(`transferInventory: item ${itemId ?? sku} not found in zone "${fromZone}"`);
        }
        if (src.quantity < qty) {
            throw new Error(`transferInventory: insufficient stock for ${src.sku} in "${fromZone}" (have ${src.quantity}, need ${qty})`);
        }

        src.quantity -= qty;
        src.expectedQuantity = Math.max(0, src.expectedQuantity - qty);
        const dstId = `${src.sku}@${toZone}`;
        let dst = this.inventory.get(dstId);
        if (dst) {
            dst.quantity += qty;
            if (dst.quantity > dst.expectedQuantity) {
                dst.expectedQuantity = dst.quantity;
            }
            if (holder !== undefined) dst.holder = holder;
        } else {
            dst = {
                id: dstId,
                sku: src.sku,
                label: src.label,
                zone: toZone,
                quantity: qty,
                expectedQuantity: qty,
                holder: holder ?? null,
                condition: src.condition,
                metadata: deepClone(src.metadata),
            };
            this.inventory.set(dstId, dst);
        }

        if (byAgentId && this.agentLocations.has(byAgentId)) {
            this.lifecycle.step({
                unit: byAgentId,
                mechanicalWorkJ: qty * Math.max(1, sp.distanceM) * 45,
                dt: Math.max(1, sp.distanceM / 1.2),
            });
        }

        this._log('inventory_transfer', {
            sku: src.sku,
            fromZone,
            toZone,
            quantity: qty,
            byAgentId,
            distanceM: sp.distanceM,
        });

        return {
            sku: src.sku,
            fromZone,
            toZone,
            quantity: qty,
            sourceRemaining: src.quantity,
            destinationQuantity: dst.quantity,
            distanceM: sp.distanceM,
        };
    }

    detectInventoryDiscrepancies() {
        const discrepancies = [];
        for (const item of this.inventory.values()) {
            const delta = item.quantity - item.expectedQuantity;
            if (delta !== 0) {
                discrepancies.push({
                    id: item.id,
                    sku: item.sku,
                    zone: item.zone,
                    expectedQuantity: item.expectedQuantity,
                    actualQuantity: item.quantity,
                    delta,
                    condition: item.condition,
                    kind: delta < 0 ? 'shortage' : 'surplus',
                });
            }
            if (item.condition === 'damaged' || item.condition === 'quarantined') {
                discrepancies.push({
                    id: item.id,
                    sku: item.sku,
                    zone: item.zone,
                    expectedQuantity: item.expectedQuantity,
                    actualQuantity: item.quantity,
                    delta,
                    condition: item.condition,
                    kind: `condition_${item.condition}`,
                });
            }
        }
        return discrepancies;
    }

    // ------------------------------------------------------------------------
    // Work Orders & Objective Verification
    // ------------------------------------------------------------------------

    createOrder(spec) {
        if (!spec || typeof spec.kind !== 'string') {
            throw new Error('createOrder requires an object with string kind');
        }
        const id = spec.id ?? this._nextId('WO');
        const status = ORDER_STATUSES.includes(spec.status) ? spec.status : 'open';
        const order = {
            id,
            kind: spec.kind,
            title: spec.title ?? `${spec.kind}:${id}`,
            status,
            zone: spec.zone ?? 'office_bay',
            assignee: spec.assignee ?? null,
            requester: spec.requester ?? null,
            priority: clamp(spec.priority ?? 0.5, 0, 1),
            createdSec: round3(spec.createdSec ?? this.time),
            updatedSec: round3(spec.updatedSec ?? this.time),
            completedSec: null,
            verificationSpec: deepClone(spec.verificationSpec ?? null),
            verificationResult: null,
            metadata: deepClone(spec.metadata ?? {}),
        };
        this.orders.set(id, order);
        this._log('order_created', { orderId: id, kind: order.kind, zone: order.zone, assignee: order.assignee });
        return deepClone(order);
    }

    assignOrder(orderId, assignee) {
        const o = this.orders.get(orderId);
        if (!o) throw new Error(`Unknown work order "${orderId}"`);
        o.assignee = assignee;
        if (o.status === 'open') o.status = 'assigned';
        o.updatedSec = round3(this.time);
        this._log('order_assigned', { orderId, assignee });
        return deepClone(o);
    }

    updateOrderStatus(orderId, status, { note = null, by = null } = {}) {
        const o = this.orders.get(orderId);
        if (!o) throw new Error(`Unknown work order "${orderId}"`);
        if (!ORDER_STATUSES.includes(status)) {
            throw new Error(`Invalid order status "${status}"`);
        }
        o.status = status;
        o.updatedSec = round3(this.time);
        if (status === 'completed') o.completedSec = round3(this.time);
        this._log('order_status', { orderId, status, note, by });
        return deepClone(o);
    }

    /**
     * Evaluate a work order's `verificationSpec` objectively against live world state.
     */
    verifyOrder(orderId, { markCompletedOnPass = true } = {}) {
        const o = this.orders.get(orderId);
        if (!o) throw new Error(`Unknown work order "${orderId}"`);
        const spec = o.verificationSpec;
        const checks = [];

        if (!spec || typeof spec !== 'object') {
            const passed = o.status === 'completed';
            checks.push({ name: 'status_completed', passed });
        } else {
            if (spec.requirePrMerged) {
                const pr = this.digital.pullRequests.find(p =>
                    (!spec.repo || p.repo === spec.repo) &&
                    (!spec.linkedIssueId || p.linkedIssueId === spec.linkedIssueId) &&
                    p.status === 'merged'
                );
                checks.push({ name: 'pr_merged', passed: Boolean(pr), prId: pr?.id ?? null });
            }
            if (spec.requirePrApproved) {
                const pr = this.digital.pullRequests.find(p =>
                    (!spec.repo || p.repo === spec.repo) &&
                    (!spec.linkedIssueId || p.linkedIssueId === spec.linkedIssueId) &&
                    (p.status === 'approved' || p.status === 'merged')
                );
                checks.push({ name: 'pr_approved', passed: Boolean(pr), prId: pr?.id ?? null });
            }
            if (spec.requireTestsPassing && spec.repo) {
                const repo = this.digital.repos[spec.repo];
                const branch = spec.branch ?? repo?.defaultBranch ?? 'main';
                const passing = Boolean(repo?.branches?.[branch]?.testsPassing);
                checks.push({ name: 'tests_passing', passed: passing, repo: spec.repo, branch });
            }
            if (spec.requireSlackChannel) {
                const needle = String(spec.requireSlackContains ?? '').toLowerCase();
                const hit = this.digital.slackMessages.some(m =>
                    m.channel === spec.requireSlackChannel &&
                    (!needle || m.text.toLowerCase().includes(needle))
                );
                checks.push({ name: 'slack_update', passed: hit, channel: spec.requireSlackChannel });
            }
            if (spec.requireInventory) {
                const reqs = Array.isArray(spec.requireInventory) ? spec.requireInventory : [spec.requireInventory];
                for (const r of reqs) {
                    const items = this.getInventory({ sku: r.sku, zone: r.zone });
                    const total = items.reduce((acc, it) => acc + it.quantity, 0);
                    const minQty = Number(r.minQuantity ?? r.quantity ?? 1);
                    checks.push({
                        name: `inventory:${r.sku}@${r.zone}`,
                        passed: total >= minQty,
                        actualQuantity: total,
                        requiredQuantity: minQty,
                    });
                }
            }
            if (spec.requireNoDiscrepanciesForSku) {
                const disc = this.detectInventoryDiscrepancies().filter(d => d.sku === spec.requireNoDiscrepanciesForSku);
                checks.push({
                    name: `no_discrepancy:${spec.requireNoDiscrepanciesForSku}`,
                    passed: disc.length === 0,
                    discrepancies: disc,
                });
            }
        }

        const passed = checks.length > 0 && checks.every(c => c.passed);
        o.verificationResult = {
            passed,
            checks,
            checkedAtSec: round3(this.time),
        };
        if (passed && markCompletedOnPass && o.status !== 'completed') {
            o.status = 'completed';
            o.completedSec = round3(this.time);
            o.updatedSec = round3(this.time);
            this._log('order_completed', { orderId, verified: true });
        }
        return deepClone(o.verificationResult);
    }

    // ------------------------------------------------------------------------
    // Digital Workspace State (Repos, PRs, Slack, Issues)
    // ------------------------------------------------------------------------

    initRepo({ name, defaultBranch = 'main', files = {}, testsPassing = true, lastTestOutput = 'ok' }) {
        this.digital.repos[name] = {
            name,
            defaultBranch,
            branches: {
                [defaultBranch]: {
                    headCommit: shortHash(`${name}:${defaultBranch}:init:${this.seed}`),
                    files: deepClone(files),
                    testsPassing: Boolean(testsPassing),
                    lastTestOutput: String(lastTestOutput),
                },
            },
            commits: [],
        };
        return deepClone(this.digital.repos[name]);
    }

    commitCode({ repo, branch = null, author, message, fileChanges = {}, testsPassing = null, testOutput = null }) {
        const r = this.digital.repos[repo];
        if (!r) throw new Error(`commitCode: unknown repo "${repo}"`);
        const targetBranch = branch ?? r.defaultBranch;
        if (!r.branches[targetBranch]) {
            r.branches[targetBranch] = deepClone(r.branches[r.defaultBranch]);
        }
        const b = r.branches[targetBranch];
        const filesChanged = Object.keys(fileChanges);
        for (const [path, content] of Object.entries(fileChanges)) {
            b.files[path] = content;
        }
        if (testsPassing !== null && testsPassing !== undefined) {
            b.testsPassing = Boolean(testsPassing);
        }
        if (testOutput !== null && testOutput !== undefined) {
            b.lastTestOutput = String(testOutput);
        }
        const sha = shortHash(`${repo}:${targetBranch}:${r.commits.length}:${message}:${round4(this.time)}`);
        b.headCommit = sha;
        const commit = {
            sha,
            branch: targetBranch,
            author,
            message,
            filesChanged,
            testsPassing: b.testsPassing,
            t: round3(this.time),
        };
        r.commits.push(commit);
        this._log('git_commit', { repo, branch: targetBranch, sha, author });
        return deepClone(commit);
    }

    createIssue({ id = null, repo, title, description = '', reporter, assignee = null, labels = [] }) {
        const issue = {
            id: id ?? this._nextId('ISS'),
            repo,
            title,
            description,
            status: 'open',
            reporter,
            assignee,
            labels: [...labels],
            linkedPrId: null,
            createdSec: round3(this.time),
            updatedSec: round3(this.time),
        };
        this.digital.issues.push(issue);
        this._log('issue_created', { issueId: issue.id, repo, title });
        return deepClone(issue);
    }

    openPullRequest({ id = null, repo, title, author, sourceBranch, targetBranch = null, reviewers = [], linkedIssueId = null }) {
        const r = this.digital.repos[repo];
        if (!r) throw new Error(`openPullRequest: unknown repo "${repo}"`);
        const tgt = targetBranch ?? r.defaultBranch;
        const srcBranchObj = r.branches[sourceBranch];
        if (!srcBranchObj) throw new Error(`openPullRequest: unknown branch "${sourceBranch}" in "${repo}"`);

        const pr = {
            id: id ?? this._nextId('PR'),
            repo,
            title,
            author,
            sourceBranch,
            targetBranch: tgt,
            status: 'open',
            reviewers: [...reviewers],
            reviews: [],
            linkedIssueId,
            testsPassing: Boolean(srcBranchObj.testsPassing),
            createdSec: round3(this.time),
            updatedSec: round3(this.time),
            mergedSec: null,
        };
        this.digital.pullRequests.push(pr);
        if (linkedIssueId) {
            const iss = this.digital.issues.find(i => i.id === linkedIssueId);
            if (iss) {
                iss.linkedPrId = pr.id;
                iss.status = 'in_progress';
                iss.updatedSec = round3(this.time);
            }
        }
        this._log('pr_opened', { prId: pr.id, repo, author, sourceBranch, targetBranch: tgt });
        return deepClone(pr);
    }

    reviewPullRequest({ prId, reviewer, decision, comment = '' }) {
        const pr = this.digital.pullRequests.find(p => p.id === prId);
        if (!pr) throw new Error(`reviewPullRequest: unknown PR "${prId}"`);
        const dec = decision === 'approve' || decision === 'approved' ? 'approved' : 'changes_requested';
        const review = { reviewer, decision: dec, comment, t: round3(this.time) };
        pr.reviews.push(review);
        if (pr.status !== 'merged' && pr.status !== 'closed') {
            pr.status = dec;
        }
        pr.updatedSec = round3(this.time);
        this._log('pr_reviewed', { prId, reviewer, decision: dec });
        return deepClone(pr);
    }

    mergePullRequest({ prId, mergedBy }) {
        const pr = this.digital.pullRequests.find(p => p.id === prId);
        if (!pr) throw new Error(`mergePullRequest: unknown PR "${prId}"`);
        const r = this.digital.repos[pr.repo];
        const src = r?.branches?.[pr.sourceBranch];
        const tgt = r?.branches?.[pr.targetBranch];
        if (!src || !tgt) throw new Error(`mergePullRequest: missing branch on "${pr.repo}"`);

        tgt.files = deepClone(src.files);
        tgt.testsPassing = Boolean(src.testsPassing);
        tgt.lastTestOutput = src.lastTestOutput;
        tgt.headCommit = src.headCommit;
        pr.testsPassing = Boolean(src.testsPassing);
        pr.status = 'merged';
        pr.mergedSec = round3(this.time);
        pr.updatedSec = round3(this.time);

        if (pr.linkedIssueId) {
            const iss = this.digital.issues.find(i => i.id === pr.linkedIssueId);
            if (iss) {
                iss.status = 'closed';
                iss.updatedSec = round3(this.time);
            }
        }
        this._log('pr_merged', { prId, repo: pr.repo, mergedBy });
        return deepClone(pr);
    }

    postSlackMessage({ channel, author, text, threadId = null, mentions = [] }) {
        const msg = {
            id: this._nextId('MSG'),
            channel,
            author,
            text: String(text),
            threadId,
            mentions: [...mentions],
            t: round3(this.time),
        };
        this.digital.slackMessages.push(msg);
        this._log('slack_message', { msgId: msg.id, channel, author });
        return deepClone(msg);
    }

    // ------------------------------------------------------------------------
    // Scheduled Events & Autonomous Background Evolution (`step(dt)`)
    // ------------------------------------------------------------------------

    scheduleEvent({ id = null, atSec, kind, payload = {} }) {
        const ev = {
            id: id ?? this._nextId('EVT'),
            atSec: round3(Number(atSec)),
            fired: false,
            kind,
            payload: deepClone(payload),
        };
        this.scheduledEvents.push(ev);
        this.scheduledEvents.sort((a, b) => a.atSec - b.atSec);
        return deepClone(ev);
    }

    _executeScheduledEvent(ev) {
        const p = ev.payload ?? {};
        if (ev.kind === 'order_arrival') {
            this.createOrder(p);
        } else if (ev.kind === 'shipment_arrival') {
            const existing = this.inventory.get(`${p.sku}@${p.zone ?? 'loading_dock'}`);
            if (existing) {
                existing.quantity += Math.max(1, Math.round(Number(p.quantity ?? 1)));
                existing.expectedQuantity += Math.max(1, Math.round(Number(p.quantity ?? 1)));
            } else {
                this.upsertInventory({
                    sku: p.sku,
                    label: p.label ?? p.sku,
                    zone: p.zone ?? 'loading_dock',
                    quantity: p.quantity ?? 1,
                    expectedQuantity: p.quantity ?? 1,
                });
            }
            this._log('shipment_arrival', { sku: p.sku, zone: p.zone ?? 'loading_dock', quantity: p.quantity ?? 1 });
        } else if (ev.kind === 'slack_message') {
            this.postSlackMessage(p);
        } else if (ev.kind === 'speak' && p.speakerId && this.agentLocations.has(p.speakerId)) {
            this.speak(p.speakerId, { text: p.text, to: p.to ?? 'all' });
        } else if (ev.kind === 'door_state' && p.from && p.to) {
            this.setDoorState(p.from, p.to, Boolean(p.doorOpen));
        }
    }

    _advanceAgentTransit(agentId, loc, dt) {
        if (!loc.transit) return false;
        const tr = loc.transit;
        tr.elapsedS += dt;
        const frac = clamp(tr.elapsedS / Math.max(1e-3, tr.durationS), 0, 1);
        loc.position = [
            round3(tr.startPos[0] + (tr.destPos[0] - tr.startPos[0]) * frac),
            round3(tr.startPos[1] + (tr.destPos[1] - tr.startPos[1]) * frac),
            round3(tr.startPos[2] + (tr.destPos[2] - tr.startPos[2]) * frac),
        ];
        // Update current zone smoothly along path
        if (tr.path.length > 1) {
            const idx = Math.min(tr.path.length - 1, Math.floor(frac * tr.path.length));
            loc.zone = tr.path[idx];
        }
        if (frac >= 1) {
            loc.zone = tr.toZone;
            loc.position = [...tr.destPos];
            if (tr.destForward) loc.forward = [...tr.destForward];
            loc.activity = 'idle';
            loc.transit = null;
            this._log('agent_arrived', { agentId, zone: loc.zone });
            return true;
        }
        return false;
    }

    _advanceAgentRoutine(agentId, loc, dt) {
        if (!loc.routine.length || loc.transit) return;
        if (loc.routineIdx >= loc.routine.length) {
            if (loc.routineLoop) loc.routineIdx = 0;
            else return;
        }
        const step = loc.routine[loc.routineIdx];
        if (!step) return;

        loc.routineElapsedS += dt;

        if (step.kind === 'wait' || step.kind === 'activity') {
            if (step.activity) loc.activity = step.activity;
            if (loc.routineElapsedS >= (step.durationS ?? 2.0)) {
                loc.routineElapsedS = 0;
                loc.routineIdx++;
            }
        } else if (step.kind === 'move') {
            if (loc.zone !== step.toZone) {
                this.moveAgentToZone(agentId, step.toZone, {
                    position: step.position ?? null,
                    forward: step.forward ?? null,
                    instant: Boolean(step.instant),
                });
            }
            loc.routineElapsedS = 0;
            loc.routineIdx++;
        } else if (step.kind === 'speak') {
            const delay = step.delayS ?? 0;
            if (loc.routineElapsedS >= delay) {
                const key = step.id ?? `step:${loc.routineIdx}:${step.text}`;
                if (!step.once || !loc.spokenOnce.includes(key)) {
                    this.speak(agentId, { text: step.text, to: step.to ?? 'all' });
                    if (step.once) loc.spokenOnce.push(key);
                }
                loc.routineElapsedS = 0;
                loc.routineIdx++;
            }
        } else if (step.kind === 'slack') {
            const delay = step.delayS ?? 0;
            if (loc.routineElapsedS >= delay) {
                const key = step.id ?? `slack:${loc.routineIdx}:${step.text}`;
                if (!step.once || !loc.spokenOnce.includes(key)) {
                    this.postSlackMessage({
                        channel: step.channel ?? '#engineering',
                        author: agentId,
                        text: step.text,
                    });
                    if (step.once) loc.spokenOnce.push(key);
                }
                loc.routineElapsedS = 0;
                loc.routineIdx++;
            }
        } else if (step.kind === 'review_open_prs') {
            if (loc.routineElapsedS >= (step.intervalS ?? 1.0)) {
                for (const pr of this.digital.pullRequests) {
                    if (pr.status !== 'open') continue;
                    if (pr.reviewers.length && !pr.reviewers.includes(agentId)) continue;
                    const repo = this.digital.repos[pr.repo];
                    const passing = Boolean(repo?.branches?.[pr.sourceBranch]?.testsPassing);
                    const decision = passing ? 'approved' : 'changes_requested';
                    const comment = passing
                        ? `LGTM from ${agentId}: unit tests pass on ${pr.sourceBranch}.`
                        : `Tests are still failing on ${pr.sourceBranch}; please fix before merge.`;
                    this.reviewPullRequest({ prId: pr.id, reviewer: agentId, decision, comment });
                    this.postSlackMessage({
                        channel: step.channel ?? '#engineering',
                        author: agentId,
                        text: `Reviewed ${pr.id} (${decision}): ${comment}`,
                    });
                }
                loc.routineElapsedS = 0;
                loc.routineIdx++;
            }
        } else if (step.kind === 'spawn_order') {
            if (loc.routineElapsedS >= (step.delayS ?? 0)) {
                const key = step.id ?? `order:${loc.routineIdx}`;
                if (!step.once || !loc.spokenOnce.includes(key)) {
                    this.createOrder({ requester: agentId, ...step.template });
                    if (step.once) loc.spokenOnce.push(key);
                }
                loc.routineElapsedS = 0;
                loc.routineIdx++;
            }
        } else {
            loc.routineElapsedS = 0;
            loc.routineIdx++;
        }
    }

    /**
     * Advance the entire persistent operational world by `dt` seconds.
     * Evolves colleague routines, zone transits, scheduled shipments/order arrivals,
     * social cognition, spatial speech clock, and device lifecycle coherently even
     * when no evaluated robot acts.
     */
    step(dt = 1.0) {
        const h = finite(dt) && dt > 0 ? dt : 0;
        const prevLogLen = this.eventLog.length;

        this.time = round4(this.time + h);
        this.stepCount++;

        // 1. Advance social cognition & spatial speech bus clocks
        this.social.step(h, { advanceSpeechBus: true });

        // 2. Fire scheduled world events up to current time
        for (const ev of this.scheduledEvents) {
            if (!ev.fired && ev.atSec <= this.time + 1e-9) {
                ev.fired = true;
                this._executeScheduledEvent(ev);
            }
        }

        // 3. Advance active transits & autonomous colleague routines
        for (const [agentId, loc] of this.agentLocations.entries()) {
            this._advanceAgentTransit(agentId, loc, h);
            this._advanceAgentRoutine(agentId, loc, h);
            // Ambient passive lifecycle recovery / cooling
            this.lifecycle.recover(agentId, h, { rate: 0.01 });
        }

        const eventsEmitted = this.eventLog.slice(prevLogLen);
        return {
            t: this.time,
            dt: h,
            stepCount: this.stepCount,
            eventsEmitted,
            activeOrders: [...this.orders.values()].filter(o => o.status !== 'completed' && o.status !== 'cancelled').length,
            floorState: this.speechBus.getFloorState(this.time),
        };
    }

    // ------------------------------------------------------------------------
    // Deterministic Plain-Data Serialization & Counterfactual Forking
    // ------------------------------------------------------------------------

    save() {
        return {
            version: 1,
            name: this.name,
            seed: this.seed,
            rngState: this.rng.save(),
            time: this.time,
            stepCount: this.stepCount,
            nextSeq: this.nextSeq,
            zones: [...this.zones.values()].map(deepClone),
            edges: [...this.edges.values()].map(deepClone),
            agentLocations: [...this.agentLocations.entries()].map(([id, loc]) => [id, deepClone(loc)]),
            inventory: [...this.inventory.values()].map(deepClone),
            orders: [...this.orders.values()].map(deepClone),
            digital: deepClone(this.digital),
            scheduledEvents: deepClone(this.scheduledEvents),
            eventLog: deepClone(this.eventLog),
            social: this.social.save(),
            lifecycle: this.lifecycle.save(),
        };
    }

    load(state) {
        if (!state || typeof state !== 'object') {
            throw new Error('PersistentOperationalWorld.load requires a saved snapshot object');
        }
        this.name = state.name ?? this.name;
        this.seed = state.seed ?? this.seed;
        this.rng.load(state.rngState ?? this.seed);
        this.time = Number(state.time ?? 0);
        this.stepCount = Number(state.stepCount ?? 0);
        this.nextSeq = Number(state.nextSeq ?? 1);

        this.zones.clear();
        for (const z of (state.zones ?? [])) this.zones.set(z.id, deepClone(z));

        this.edges.clear();
        for (const e of (state.edges ?? [])) this.edges.set(edgeKey(e.from, e.to), deepClone(e));

        this.agentLocations.clear();
        for (const [id, loc] of (state.agentLocations ?? [])) {
            this.agentLocations.set(id, deepClone(loc));
        }

        this.inventory.clear();
        for (const it of (state.inventory ?? [])) this.inventory.set(it.id, deepClone(it));

        this.orders.clear();
        for (const o of (state.orders ?? [])) this.orders.set(o.id, deepClone(o));

        this.digital = deepClone(state.digital ?? { repos: {}, pullRequests: [], slackMessages: [], issues: [] });
        this.scheduledEvents = deepClone(state.scheduledEvents ?? []);
        this.eventLog = deepClone(state.eventLog ?? []);

        if (state.social) this.social.load(state.social);
        if (state.lifecycle) this.lifecycle.load(state.lifecycle);
        this._bindSpeechOcclusion();
        return this;
    }

    /** Create an independent counterfactual clone of this operational world at the exact current state. */
    fork() {
        const snap = this.save();
        const clone = new PersistentOperationalWorld({
            name: this.name,
            seed: this.seed,
            useDefaultZones: false,
            sampleRate: this.speechBus.sampleRate,
        });
        clone.load(snap);
        return clone;
    }
}

// ============================================================================
// Factory Helpers
// ============================================================================

/**
 * Software engineering team persistent operational world:
 *   - Colleague `maya` (Staff Engineer, `office_bay`) holds private internal beliefs (strictly
 *     epistemically isolated!), verbally assigns bugfix `ISS-101` in `src/parser.py` via
 *     `SpatialSpeechBus` during autonomous evolution, and reviews open PRs on `commandagi-core`.
 *   - Colleague `liam` (QA Lead, `meeting_room`) runs an autonomous routine across zones and posts
 *     release-readiness updates in `#engineering`.
 *   - Evaluated agent `dev_agent` sits in `office_bay` within clear conversational range of `maya`.
 */
export function createSoftwareTeamWorld({ seed = 42, agentId = 'dev_agent' } = {}) {
    const world = new PersistentOperationalWorld({
        name: 'software-team-world',
        seed,
    });

    world.initRepo({
        name: 'commandagi-core',
        defaultBranch: 'main',
        testsPassing: false,
        lastTestOutput: 'FAILED tests/test_parser.py::test_empty_header - ValueError: empty header',
        files: {
            'src/parser.py': 'def parse_header(line):\n    return line.split(":")[1]\n',
            'tests/test_parser.py': 'def test_empty_header():\n    assert parse_header("") == ""\n',
        },
    });

    world.createIssue({
        id: 'ISS-101',
        repo: 'commandagi-core',
        title: 'Fix crash on empty header in src/parser.py',
        description: 'parse_header raises IndexError/ValueError on empty header lines.',
        reporter: 'maya',
        assignee: agentId,
        labels: ['bug', 'p1'],
    });

    world.createOrder({
        id: 'WO-SW-101',
        kind: 'software_bugfix',
        title: 'Fix ISS-101 in src/parser.py, merge approved PR, and notify #engineering',
        zone: 'office_bay',
        assignee: agentId,
        requester: 'maya',
        priority: 0.9,
        verificationSpec: {
            repo: 'commandagi-core',
            branch: 'main',
            linkedIssueId: 'ISS-101',
            requireTestsPassing: true,
            requirePrApproved: true,
            requirePrMerged: true,
            requireSlackChannel: '#engineering',
            requireSlackContains: 'ISS-101',
        },
    });

    world.postSlackMessage({
        channel: '#engineering',
        author: 'liam',
        text: 'Nightly CI failed on commandagi-core (ISS-101 in src/parser.py).',
    });

    // Colleague Maya in office_bay (holds PRIVATE beliefs that MUST NEVER leak to dev_agent!)
    world.registerAgent('maya', {
        kind: 'human',
        role: 'staff_engineer',
        expertise: ['python', 'distributed_systems', 'code_review'],
        zone: 'office_bay',
        position: [-0.8, 0.4, 1.62],
        forward: [1, 0, 0],
        vocalProfile: { pitchHz: 210, speakingRateWps: 2.7 },
        beliefs: [
            {
                id: 'maya-private-secret',
                statement: 'PRIVATE_COMP_REVIEW: Q4 bonus pool is 18 percent and confidential.',
                confidence: 0.99,
                source: 'hr_confidential',
                private: true,
            },
            {
                id: 'maya-bug-note',
                statement: 'ISS-101 root cause is missing colon guard in src/parser.py',
                confidence: 0.95,
                source: 'inspection',
                private: true,
            },
        ],
        goals: [
            { id: 'maya-goal-ship', description: 'Unblock nightly CI by fixing ISS-101', priority: 0.95, private: true },
        ],
        routine: [
            {
                id: 'maya-assign-iss101',
                kind: 'speak',
                to: agentId,
                delayS: 0.5,
                once: true,
                text: 'Hey, please fix issue ISS-101 in parser.py, open a pull request, and post in engineering when tests pass.',
            },
            { kind: 'review_open_prs', intervalS: 1.0, channel: '#engineering' },
            { kind: 'activity', activity: 'reviewing_code', durationS: 2.0 },
        ],
    });

    // Colleague Liam in meeting_room (moves autonomously to office_bay and posts QA status)
    world.registerAgent('liam', {
        kind: 'human',
        role: 'qa_release_engineer',
        expertise: ['ci', 'testing', 'release'],
        zone: 'meeting_room',
        position: [8.8, 0.2, 1.68],
        forward: [-1, 0, 0],
        vocalProfile: { pitchHz: 132, speakingRateWps: 2.5 },
        beliefs: [
            {
                id: 'liam-private-audit',
                statement: 'PRIVATE_RELEASE_KEY: staging-token-9941 must not be shared aloud.',
                confidence: 1.0,
                source: 'ops_vault',
                private: true,
            },
        ],
        routine: [
            { kind: 'wait', durationS: 3.0 },
            { kind: 'move', toZone: 'office_bay' },
            {
                id: 'liam-qa-ping',
                kind: 'slack',
                channel: '#engineering',
                once: true,
                text: 'QA release cut is waiting on ISS-101 merge to main.',
            },
            { kind: 'activity', activity: 'monitoring_ci', durationS: 5.0 },
        ],
    });

    // Evaluated agent positioned near Maya in office_bay
    world.registerAgent(agentId, {
        kind: 'robot',
        role: 'software_engineer_agent',
        expertise: ['python', 'git', 'debugging'],
        zone: 'office_bay',
        position: [0.6, 0.4, 1.45],
        forward: [-1, 0, 0],
        vocalProfile: { pitchHz: 155, speakingRateWps: 2.6 },
        goals: [
            { id: 'dev-goal-main', description: 'Collaborate with team and resolve assigned engineering work orders', priority: 0.9 },
        ],
    });

    return world;
}

/**
 * Multi-aisle warehouse logistics persistent operational world:
 *   - Multi-zone pallet inventory across `warehouse_aisle`, `loading_dock`, and `datacenter_aisle`.
 *   - Intentional initial stock discrepancy (`SKU-SRV-4U`: expected 6, actual 4 in `warehouse_aisle`,
 *     with replenishment stock staged at `loading_dock`).
 *   - Colleagues `priya` (Warehouse Lead, `warehouse_aisle`) and `carlos` (Dock Supervisor,
 *     `loading_dock`) run autonomous routines, verbal handoff coordination via `SpatialSpeechBus`,
 *     and scheduled shipment/work-order arrivals.
 */
export function createWarehouseLogisticsWorld({ seed = 42, agentId = 'warehouse_bot' } = {}) {
    const world = new PersistentOperationalWorld({
        name: 'warehouse-logistics-world',
        seed,
    });

    // Seed multi-zone persistent inventory with a real discrepancy in warehouse_aisle
    world.upsertInventory({
        sku: 'SKU-SRV-4U',
        label: '4U Rackmount Server Pallet',
        zone: 'warehouse_aisle',
        quantity: 4,
        expectedQuantity: 6, // Deliberate -2 shortage discrepancy!
        condition: 'good',
    });
    world.upsertInventory({
        sku: 'SKU-SRV-4U',
        label: '4U Rackmount Server Pallet',
        zone: 'loading_dock',
        quantity: 5,
        expectedQuantity: 5,
        condition: 'good',
    });
    world.upsertInventory({
        sku: 'SKU-NVME-TRAY',
        label: 'NVMe Hot-Swap Spare Tray Crate',
        zone: 'warehouse_aisle',
        quantity: 3,
        expectedQuantity: 3,
        condition: 'good',
    });
    world.upsertInventory({
        sku: 'SKU-COOL-VALVE',
        label: 'Liquid Cooling Manifold Box',
        zone: 'warehouse_aisle',
        quantity: 1,
        expectedQuantity: 1,
        condition: 'damaged', // Deliberate damaged item discrepancy!
    });

    // Work orders with objective state verification
    world.createOrder({
        id: 'WO-WH-201',
        kind: 'inventory_replenishment',
        title: 'Replenish 2 units of SKU-SRV-4U from loading_dock to warehouse_aisle',
        zone: 'warehouse_aisle',
        assignee: agentId,
        requester: 'priya',
        priority: 0.9,
        verificationSpec: {
            requireInventory: { sku: 'SKU-SRV-4U', zone: 'warehouse_aisle', minQuantity: 6 },
            requireNoDiscrepanciesForSku: 'SKU-SRV-4U',
        },
    });

    world.createOrder({
        id: 'WO-WH-202',
        kind: 'zone_transfer',
        title: 'Deliver 2 units of SKU-NVME-TRAY from warehouse_aisle to datacenter_aisle',
        zone: 'datacenter_aisle',
        assignee: agentId,
        requester: 'carlos',
        priority: 0.8,
        verificationSpec: {
            requireInventory: { sku: 'SKU-NVME-TRAY', zone: 'datacenter_aisle', minQuantity: 2 },
        },
    });

    // Colleague Priya (Warehouse Lead in warehouse_aisle)
    world.registerAgent('priya', {
        kind: 'human',
        role: 'warehouse_lead',
        expertise: ['inventory_audit', 'logistics', 'safety'],
        zone: 'warehouse_aisle',
        position: [-1.0, 14.0, 1.62],
        forward: [1, 0, 0],
        vocalProfile: { pitchHz: 205, speakingRateWps: 2.6 },
        beliefs: [
            {
                id: 'priya-private-audit',
                statement: 'PRIVATE_VENDOR_PENALTY: Carrier B is under SLA review for damaged crates.',
                confidence: 0.95,
                source: 'procurement',
                private: true,
            },
        ],
        routine: [
            {
                id: 'priya-handoff-call',
                kind: 'speak',
                to: agentId,
                delayS: 0.5,
                once: true,
                text: 'We are two pallets short on SKU-SRV-4U in warehouse aisle. Please transfer two units from loading dock.',
            },
            { kind: 'activity', activity: 'cycle_counting', durationS: 4.0 },
        ],
    });

    // Colleague Carlos (Dock Supervisor in loading_dock)
    world.registerAgent('carlos', {
        kind: 'human',
        role: 'dock_supervisor',
        expertise: ['receiving', 'forklift_coordination', 'dispatch'],
        zone: 'loading_dock',
        position: [0.5, 26.5, 1.72],
        forward: [0, -1, 0],
        vocalProfile: { pitchHz: 125, speakingRateWps: 2.4 },
        routine: [
            { kind: 'wait', durationS: 2.0 },
            {
                id: 'carlos-dock-slack',
                kind: 'slack',
                channel: '#warehouse-ops',
                once: true,
                text: 'Bay 2 pallet staging complete: SKU-SRV-4U ready for pickup at loading_dock.',
            },
            { kind: 'activity', activity: 'dock_staging', durationS: 5.0 },
        ],
    });

    // Evaluated autonomous logistics robot in warehouse_aisle
    world.registerAgent(agentId, {
        kind: 'robot',
        role: 'warehouse_mobile_manipulator',
        expertise: ['pallet_transfer', 'barcode_scan', 'handoff'],
        zone: 'warehouse_aisle',
        position: [0.6, 14.0, 1.38],
        forward: [-1, 0, 0],
        vocalProfile: { pitchHz: 150, speakingRateWps: 2.5 },
        goals: [
            { id: 'wh-goal-orders', description: 'Resolve warehouse inventory discrepancies and fulfill transfer orders', priority: 0.9 },
        ],
    });

    // Scheduled autonomous world events (incoming dock shipment + urgent order arrival!)
    world.scheduleEvent({
        id: 'EVT-DOCK-SHIPMENT-1',
        atSec: 6.0,
        kind: 'shipment_arrival',
        payload: { sku: 'SKU-OPTIC-CABLE', label: 'OM4 Fiber Trunk Spool', zone: 'loading_dock', quantity: 4 },
    });
    world.scheduleEvent({
        id: 'EVT-ORDER-ARRIVAL-1',
        atSec: 8.0,
        kind: 'order_arrival',
        payload: {
            id: 'WO-WH-203',
            kind: 'zone_transfer',
            title: 'Move 2 OM4 Fiber Trunk Spools from loading_dock to datacenter_aisle',
            zone: 'datacenter_aisle',
            assignee: agentId,
            requester: 'carlos',
            priority: 0.75,
            verificationSpec: {
                requireInventory: { sku: 'SKU-OPTIC-CABLE', zone: 'datacenter_aisle', minQuantity: 2 },
            },
        },
    });

    return world;
}

export { FLOOR_STATES };
