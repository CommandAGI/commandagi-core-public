/**
 * High-rate hardware telemetry bus isolation for local-host drivers.
 *
 * Keeps 500 Hz - 1 kHz robot DDS / CAN / Serial telemetry from starving the
 * main Node event loop or HTTP/MCP control plane:
 *   - Fixed-size ring buffer (`capacity`, default 256) with O(1) push and zero
 *     unbounded queueing.
 *   - Latest-frame and coalesced subscription semantics (`latest(topic?)`,
 *     `recent(n, topic?)`, `subscribe(listener, { topic, intervalMs })`) plus
 *     accurate `receivedFrames`, `droppedFrames`, and rolling `rateHz`.
 *   - Stall/watchdog detection (`health(nowMs)`) against `stallMs` (default
 *     3000 ms, matching the driver `readGraceMs` hardware grace window).
 *   - Optional `worker_threads` isolated poller (`createIsolatedTelemetryWorker`)
 *     that polls up to 1000 Hz inside a dedicated worker thread and posts
 *     coalesced snapshots to the main thread at a bounded `publishHz` (default
 *     30 Hz), with deterministic `stop()` / `terminate()` cleanup.
 *
 * Zero external dependencies; pure Node ESM.
 */
import { Worker } from 'node:worker_threads';

export const DEFAULT_CAPACITY = 256;
export const DEFAULT_STALL_MS = 3000;
export const DEFAULT_RATE_WINDOW_MS = 1000;
export const DEFAULT_MAX_TOPICS = 1024;
export const DEFAULT_PUBLISH_HZ = 30;
export const DEFAULT_POLL_HZ = 500;
export const MAX_POLL_HZ = 1000;

const RATE_BUCKETS = 10;

function positiveInt(value, fallback, name) {
    if (value === undefined)
        return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1)
        throw new RangeError(`${name} must be a positive integer (got ${value})`);
    return n;
}

function nonNegativeNumber(value, fallback, name) {
    if (value === undefined)
        return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0)
        throw new RangeError(`${name} must be a non-negative finite number (got ${value})`);
    return n;
}

function boundedHz(value, fallback, max, name) {
    if (value === undefined)
        return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0)
        throw new RangeError(`${name} must be a positive finite number (got ${value})`);
    return Math.min(max, n);
}

/**
 * Create a bounded, lock-free-style ring-buffer telemetry bus with
 * latest-frame lookups, coalesced subscriptions, and stall/watchdog health.
 */
export function createTelemetryBus(opts = {}) {
    const capacity = positiveInt(opts.capacity, DEFAULT_CAPACITY, 'capacity');
    const stallMs = nonNegativeNumber(opts.stallMs, DEFAULT_STALL_MS, 'stallMs');
    const rateWindowMs = positiveInt(opts.rateWindowMs, DEFAULT_RATE_WINDOW_MS, 'rateWindowMs');
    const maxTopics = positiveInt(opts.maxTopics, DEFAULT_MAX_TOPICS, 'maxTopics');
    const now = typeof opts.now === 'function' ? opts.now : Date.now;
    const onSubscriberError = typeof opts.onSubscriberError === 'function' ? opts.onSubscriberError : null;

    const ring = new Array(capacity);
    let head = 0;
    let size = 0;
    let seq = 0;
    let receivedFrames = 0;
    let droppedFrames = 0;
    let lastFrame = null;
    let lastFrameAt = null;
    let startMs = now();

    const latestByTopic = new Map();
    const subscribers = new Set();

    // Fixed-size sliding-window rate estimator (O(1) memory and amortized O(1) update).
    const bucketWidthMs = Math.max(1, rateWindowMs / RATE_BUCKETS);
    const buckets = new Float64Array(RATE_BUCKETS);
    let bucketIndex = 0;
    let bucketStartMs = startMs;
    let windowTotal = 0;

    function resetBuckets(atMs) {
        buckets.fill(0);
        bucketIndex = 0;
        bucketStartMs = atMs;
        windowTotal = 0;
    }

    function advanceBuckets(atMs) {
        if (atMs < bucketStartMs)
            return;
        const steps = Math.floor((atMs - bucketStartMs) / bucketWidthMs);
        if (steps <= 0)
            return;
        if (steps >= RATE_BUCKETS) {
            resetBuckets(atMs);
            return;
        }
        for (let i = 0; i < steps; i++) {
            bucketIndex = (bucketIndex + 1) % RATE_BUCKETS;
            windowTotal -= buckets[bucketIndex];
            buckets[bucketIndex] = 0;
        }
        bucketStartMs += steps * bucketWidthMs;
    }

    function computeRateHz(atMs) {
        if (receivedFrames === 0)
            return 0;
        advanceBuckets(atMs);
        if (windowTotal <= 0)
            return 0;
        return windowTotal * (1000 / rateWindowMs);
    }

    function setLatestForTopic(topic, frame) {
        if (latestByTopic.has(topic)) {
            latestByTopic.delete(topic);
        }
        else if (latestByTopic.size >= maxTopics) {
            const oldestKey = latestByTopic.keys().next().value;
            if (oldestKey !== undefined)
                latestByTopic.delete(oldestKey);
        }
        latestByTopic.set(topic, frame);
    }

    function notifySubscribers(frame) {
        if (subscribers.size === 0)
            return;
        for (const sub of subscribers) {
            if (sub.closed)
                continue;
            if (sub.topic !== null && sub.topic !== frame.topic)
                continue;
            if (sub.dirty)
                sub.pendingDropped++;
            sub.pendingFrame = frame;
            sub.dirty = true;
            if (!sub.scheduled) {
                sub.scheduled = true;
                if (sub.intervalMs > 0) {
                    sub.timer = setTimeout(sub.deliver, sub.intervalMs);
                    sub.timer.unref?.();
                }
                else {
                    queueMicrotask(sub.deliver);
                }
            }
        }
    }

    /**
     * Push a telemetry frame into the fixed-size ring buffer.
     * Accepts either `push({ topic, payload, tsMs })` or `push(topic, payload, tsMs)`.
     * Never queues unbounded arrays; oldest unread entries are overwritten and
     * counted in `droppedFrames`.
     */
    function push(frameOrTopic, payloadArg, tsMsArg) {
        let topic;
        let payload;
        let tsMs;
        if (frameOrTopic !== null && typeof frameOrTopic === 'object' && ('payload' in frameOrTopic || 'topic' in frameOrTopic)) {
            topic = frameOrTopic.topic === undefined || frameOrTopic.topic === null ? 'default' : String(frameOrTopic.topic);
            payload = frameOrTopic.payload;
            tsMs = frameOrTopic.tsMs;
        }
        else {
            topic = frameOrTopic === undefined || frameOrTopic === null ? 'default' : String(frameOrTopic);
            payload = payloadArg;
            tsMs = tsMsArg;
        }
        const timestamp = Number.isFinite(Number(tsMs)) ? Number(tsMs) : now();
        const isFirst = receivedFrames === 0;
        const frame = {
            seq: ++seq,
            tsMs: timestamp,
            topic,
            payload
        };

        if (size === capacity)
            droppedFrames++;
        ring[head] = frame;
        head = (head + 1) % capacity;
        if (size < capacity)
            size++;

        receivedFrames++;
        lastFrame = frame;
        lastFrameAt = timestamp;
        setLatestForTopic(topic, frame);

        if (isFirst) {
            resetBuckets(timestamp);
            buckets[bucketIndex]++;
            windowTotal++;
        }
        else if (timestamp >= bucketStartMs - rateWindowMs) {
            advanceBuckets(timestamp);
            buckets[bucketIndex]++;
            windowTotal++;
        }

        notifySubscribers(frame);
        return frame;
    }

    /**
     * Return the latest frame overall, or for the given `topic`.
     * Returns `null` when no matching frame has been received.
     */
    function latest(topic) {
        if (topic === undefined || topic === null)
            return lastFrame;
        return latestByTopic.get(String(topic)) ?? null;
    }

    /**
     * Return up to `n` most recent frames in chronological order (oldest -> newest),
     * optionally filtered to `topic`.
     */
    function recent(n = capacity, topic) {
        const limit = Number(n);
        if (!Number.isFinite(limit) || limit <= 0 || size === 0)
            return [];
        const want = Math.min(size, Math.floor(limit));
        const filterTopic = topic === undefined || topic === null ? null : String(topic);
        const start = size === capacity ? head : 0;

        if (filterTopic === null) {
            const out = new Array(want);
            const skip = size - want;
            for (let i = 0; i < want; i++)
                out[i] = ring[(start + skip + i) % capacity];
            return out;
        }

        const out = [];
        for (let offset = size - 1; offset >= 0 && out.length < want; offset--) {
            const frame = ring[(start + offset) % capacity];
            if (frame && frame.topic === filterTopic)
                out.push(frame);
        }
        out.reverse();
        return out;
    }

    /**
     * Subscribe with coalesced delivery: bursts within a microtask (or `intervalMs`)
     * collapse into one callback with the latest matching frame and the count of
     * coalesced/skipped frames.
     */
    function subscribe(listener, subOpts = {}) {
        if (typeof listener !== 'function')
            throw new TypeError('subscribe listener must be a function');
        const topic = subOpts.topic === undefined || subOpts.topic === null ? null : String(subOpts.topic);
        const intervalMs = nonNegativeNumber(subOpts.intervalMs, 0, 'intervalMs');
        const sub = {
            topic,
            intervalMs,
            dirty: false,
            scheduled: false,
            closed: false,
            timer: null,
            pendingFrame: null,
            pendingDropped: 0,
            deliver() {
                sub.timer = null;
                sub.scheduled = false;
                if (sub.closed || !sub.dirty)
                    return;
                const frame = sub.pendingFrame;
                const dropped = sub.pendingDropped;
                sub.pendingFrame = null;
                sub.pendingDropped = 0;
                sub.dirty = false;
                try {
                    listener(frame, {
                        dropped,
                        receivedFrames,
                        droppedFrames,
                        topic: frame.topic
                    });
                }
                catch (err) {
                    if (onSubscriberError)
                        onSubscriberError(err);
                }
            }
        };
        subscribers.add(sub);
        return function unsubscribe() {
            sub.closed = true;
            sub.dirty = false;
            sub.pendingFrame = null;
            sub.pendingDropped = 0;
            if (sub.timer !== null) {
                clearTimeout(sub.timer);
                sub.timer = null;
            }
            sub.scheduled = false;
            subscribers.delete(sub);
        };
    }

    /**
     * Evaluate watchdog/stall health at `nowMs`.
     * A bus is `stalled` when silence exceeds `stallMs` (default 3000 ms).
     */
    function health(nowMs = now()) {
        const t = Number.isFinite(Number(nowMs)) ? Number(nowMs) : now();
        const silenceMs = lastFrameAt === null
            ? Math.max(0, t - startMs)
            : Math.max(0, t - lastFrameAt);
        const stalled = silenceMs > stallMs;
        const healthy = lastFrameAt !== null && !stalled;
        return {
            healthy,
            stalled,
            silenceMs,
            rateHz: computeRateHz(t),
            droppedFrames,
            receivedFrames,
            stallMs,
            lastFrameAt
        };
    }

    function stats(nowMs = now()) {
        const t = Number.isFinite(Number(nowMs)) ? Number(nowMs) : now();
        return {
            capacity,
            size,
            receivedFrames,
            droppedFrames,
            rateHz: computeRateHz(t),
            lastFrameAt,
            topicCount: latestByTopic.size
        };
    }

    function reset(atMs = now()) {
        ring.fill(undefined);
        head = 0;
        size = 0;
        seq = 0;
        receivedFrames = 0;
        droppedFrames = 0;
        lastFrame = null;
        lastFrameAt = null;
        startMs = atMs;
        latestByTopic.clear();
        resetBuckets(atMs);
        for (const sub of subscribers) {
            sub.dirty = false;
            sub.pendingFrame = null;
            sub.pendingDropped = 0;
        }
    }

    function close() {
        for (const sub of Array.from(subscribers)) {
            sub.closed = true;
            sub.dirty = false;
            sub.pendingFrame = null;
            sub.pendingDropped = 0;
            if (sub.timer !== null) {
                clearTimeout(sub.timer);
                sub.timer = null;
            }
            sub.scheduled = false;
            subscribers.delete(sub);
        }
    }

    return {
        push,
        latest,
        recent,
        subscribe,
        health,
        stats,
        reset,
        close,
        dispose: close,
        get capacity() { return capacity; },
        get size() { return size; },
        get stallMs() { return stallMs; },
        get receivedFrames() { return receivedFrames; },
        get droppedFrames() { return droppedFrames; },
        get lastFrameAt() { return lastFrameAt; },
        get rateHz() { return computeRateHz(now()); }
    };
}

function buildInlineWorkerSource(pollFnSource) {
    const userPollExpr = pollFnSource ? `(${pollFnSource})` : 'null';
    return `'use strict';
const { parentPort, workerData } = require('node:worker_threads');

const pollHz = Math.max(1, Math.min(${MAX_POLL_HZ}, Number(workerData.pollHz) || ${DEFAULT_POLL_HZ}));
const publishHz = Math.max(1, Math.min(${MAX_POLL_HZ}, Number(workerData.publishHz) || ${DEFAULT_PUBLISH_HZ}));
const maxTopics = Math.max(1, Math.floor(Number(workerData.maxTopics) || ${DEFAULT_MAX_TOPICS}));
const defaultTopic = workerData.topic ? String(workerData.topic) : 'telemetry';
const userData = workerData.userData;
const pollIntervalMs = Math.max(1, Math.round(1000 / pollHz));
const publishIntervalMs = Math.max(1, Math.round(1000 / publishHz));

const userPoll = ${userPollExpr};

let stopped = false;
let polls = 0;
let published = 0;
let dropped = 0;
let seq = 0;
let lastFrame = null;
let pendingCount = 0;
let pendingByTopic = new Map();
const startedAt = Date.now();

function recordSample(sample, tsMs) {
    if (sample === undefined || sample === null)
        return;
    let topic = defaultTopic;
    let payload = sample;
    let frameTs = tsMs;
    if (typeof sample === 'object' && ('payload' in sample)) {
        if (sample.topic !== undefined && sample.topic !== null)
            topic = String(sample.topic);
        payload = sample.payload;
        if (Number.isFinite(Number(sample.tsMs)))
            frameTs = Number(sample.tsMs);
    }
    const frame = { seq: ++seq, tsMs: frameTs, topic, payload };
    lastFrame = frame;
    if (pendingByTopic.has(topic)) {
        dropped++;
        pendingByTopic.delete(topic);
    }
    else if (pendingByTopic.size >= maxTopics) {
        const oldestKey = pendingByTopic.keys().next().value;
        if (oldestKey !== undefined) {
            pendingByTopic.delete(oldestKey);
            dropped++;
        }
    }
    pendingByTopic.set(topic, frame);
    pendingCount++;
}

function runPollTick() {
    if (stopped)
        return;
    const tsMs = Date.now();
    polls++;
    try {
        const result = userPoll
            ? userPoll({ seq: polls, tsMs, topic: defaultTopic, workerData: userData })
            : { tick: polls, tsMs };
        recordSample(result, tsMs);
    }
    catch (err) {
        parentPort.postMessage({
            type: 'error',
            message: err && err.message ? String(err.message) : String(err)
        });
    }
}

function flushSnapshot(force) {
    if (pendingCount === 0 && !force)
        return;
    if (pendingCount === 0)
        return;
    const frames = Array.from(pendingByTopic.values());
    const batchDropped = dropped;
    pendingByTopic = new Map();
    pendingCount = 0;
    const elapsedMs = Math.max(1, Date.now() - startedAt);
    published++;
    parentPort.postMessage({
        type: 'snapshot',
        frames,
        latest: lastFrame,
        polls,
        published,
        dropped: batchDropped,
        workerRateHz: (polls * 1000) / elapsedMs,
        tsMs: Date.now()
    });
}

const pollTimer = setInterval(runPollTick, pollIntervalMs);
const publishTimer = setInterval(() => flushSnapshot(false), publishIntervalMs);

function shutdown() {
    if (stopped)
        return;
    stopped = true;
    clearInterval(pollTimer);
    clearInterval(publishTimer);
    flushSnapshot(true);
    const elapsedMs = Math.max(1, Date.now() - startedAt);
    parentPort.postMessage({
        type: 'stopped',
        polls,
        published,
        dropped,
        workerRateHz: (polls * 1000) / elapsedMs,
        tsMs: Date.now()
    });
}

parentPort.on('message', msg => {
    if (!msg || typeof msg !== 'object')
        return;
    if (msg.type === 'stop')
        shutdown();
    else if (msg.type === 'flush')
        flushSnapshot(true);
});

// Emit one immediate sample so fast consumers can observe readiness without waiting a full tick.
runPollTick();
`;
}

/**
 * Spawn an isolated `node:worker_threads` telemetry poller that samples hardware
 * at up to 1000 Hz on a dedicated thread and delivers coalesced snapshots to the
 * main thread at a bounded `publishHz` (default 30 Hz).
 *
 * Guarantees deterministic cleanup via `stop()` / `terminate()` so tests and
 * host shutdown never hang on open worker handles.
 */
export function createIsolatedTelemetryWorker(opts = {}) {
    const pollHz = boundedHz(opts.pollHz, DEFAULT_POLL_HZ, MAX_POLL_HZ, 'pollHz');
    const publishHz = boundedHz(opts.publishHz, DEFAULT_PUBLISH_HZ, MAX_POLL_HZ, 'publishHz');
    const maxTopics = positiveInt(opts.maxTopics, DEFAULT_MAX_TOPICS, 'maxTopics');
    const topic = opts.topic === undefined || opts.topic === null ? 'telemetry' : String(opts.topic);
    const ownsBus = !opts.bus;
    const bus = opts.bus ?? createTelemetryBus({
        capacity: opts.capacity,
        stallMs: opts.stallMs,
        rateWindowMs: opts.rateWindowMs,
        maxTopics,
        now: opts.now
    });
    const onSnapshot = typeof opts.onSnapshot === 'function' ? opts.onSnapshot : null;
    const onError = typeof opts.onError === 'function' ? opts.onError : null;
    const stopGraceMs = positiveInt(opts.stopGraceMs, 500, 'stopGraceMs');

    let worker;
    if (opts.workerModule) {
        worker = new Worker(opts.workerModule, {
            workerData: {
                pollHz,
                publishHz,
                maxTopics,
                topic,
                userData: opts.workerData
            }
        });
    }
    else {
        const pollFnSource = typeof opts.pollFn === 'function' ? opts.pollFn.toString() : null;
        if (opts.pollFn !== undefined && pollFnSource === null)
            throw new TypeError('pollFn must be a function when provided');
        worker = new Worker(buildInlineWorkerSource(pollFnSource), {
            eval: true,
            workerData: {
                pollHz,
                publishHz,
                maxTopics,
                topic,
                userData: opts.workerData
            }
        });
    }
    worker.unref();

    let running = true;
    let terminated = false;
    let stoppingPromise = null;
    let polls = 0;
    let snapshotsPublished = 0;
    let snapshotsReceived = 0;
    let droppedInWorker = 0;
    let workerRateHz = 0;
    let resolveStopped = null;
    const stoppedAck = new Promise(resolve => {
        resolveStopped = resolve;
    });

    worker.on('message', msg => {
        if (!msg || typeof msg !== 'object')
            return;
        if (msg.type === 'snapshot') {
            snapshotsReceived++;
            polls = Math.max(polls, Number(msg.polls) || 0);
            snapshotsPublished = Math.max(snapshotsPublished, Number(msg.published) || 0);
            droppedInWorker = Math.max(droppedInWorker, Number(msg.dropped) || 0);
            if (Number.isFinite(Number(msg.workerRateHz)))
                workerRateHz = Number(msg.workerRateHz);

            const frames = Array.isArray(msg.frames) ? msg.frames : (msg.latest ? [msg.latest] : []);
            for (const frame of frames) {
                if (!frame)
                    continue;
                bus.push({
                    topic: frame.topic ?? topic,
                    payload: frame.payload,
                    tsMs: frame.tsMs ?? msg.tsMs
                });
            }
            if (onSnapshot) {
                try {
                    onSnapshot(msg, bus);
                }
                catch (err) {
                    if (onError)
                        onError(err);
                }
            }
        }
        else if (msg.type === 'stopped') {
            polls = Math.max(polls, Number(msg.polls) || 0);
            snapshotsPublished = Math.max(snapshotsPublished, Number(msg.published) || 0);
            droppedInWorker = Math.max(droppedInWorker, Number(msg.dropped) || 0);
            if (Number.isFinite(Number(msg.workerRateHz)))
                workerRateHz = Number(msg.workerRateHz);
            resolveStopped?.(msg);
        }
        else if (msg.type === 'error') {
            const err = new Error(msg.message || 'telemetry worker error');
            if (onError)
                onError(err);
        }
    });

    worker.on('error', err => {
        if (onError)
            onError(err);
    });

    worker.on('exit', () => {
        running = false;
        terminated = true;
        resolveStopped?.(null);
    });

    function workerStats() {
        return {
            pollHz,
            publishHz,
            polls,
            snapshotsPublished,
            snapshotsReceived,
            droppedInWorker,
            workerRateHz,
            running,
            terminated
        };
    }

    async function terminate() {
        if (terminated)
            return workerStats();
        running = false;
        try {
            await worker.terminate();
        }
        finally {
            terminated = true;
            if (ownsBus)
                bus.close();
        }
        return workerStats();
    }

    function stop() {
        if (stoppingPromise)
            return stoppingPromise;
        stoppingPromise = (async () => {
            if (terminated)
                return workerStats();
            running = false;
            let graceTimer = null;
            try {
                try {
                    worker.postMessage({ type: 'stop' });
                }
                catch { /* worker may already be closing */ }
                await Promise.race([
                    stoppedAck,
                    new Promise(resolve => {
                        graceTimer = setTimeout(resolve, stopGraceMs);
                        graceTimer.unref?.();
                    })
                ]);
            }
            finally {
                if (graceTimer !== null)
                    clearTimeout(graceTimer);
                await terminate();
            }
            return workerStats();
        })();
        return stoppingPromise;
    }

    return {
        bus,
        worker,
        stop,
        terminate,
        workerStats,
        health: nowMs => bus.health(nowMs),
        latest: t => bus.latest(t),
        recent: (n, t) => bus.recent(n, t),
        get running() { return running; },
        get terminated() { return terminated; }
    };
}
