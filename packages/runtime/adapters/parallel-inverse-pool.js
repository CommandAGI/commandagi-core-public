/**
 * Multi-Core `worker_threads` Parallel Inverse Evaluation Pool for CommandAGI
 * (`core/packages/runtime/adapters`).
 *
 * Pure ES module — zero external npm dependencies, Node >=22 multi-core `worker_threads`
 * with automatic graceful single-thread fallback when `numWorkers <= 1`, `candidates.length <= 1`,
 * or `node:worker_threads` is unavailable (browser environments).
 *
 * Exports:
 *   - ParallelInversePool : Persistent worker pool exposing:
 *       - init()
 *       - evaluateBatch(candidates, sharedContext, options)
 *       - runParallelMultiStart({ starts, workerModulePath, exportName, sharedContext, ... })
 *       - runParallelEnsembleKalman({ ensemble, iterations, workerModulePath, exportName, sharedContext, ... })
 *       - close()
 */

const TAU = Math.PI * 2;

let nodeWorkerThreads = null;
let nodeOs = null;
let nodeUrl = null;
let nodePath = null;

try {
    nodeWorkerThreads = await import('node:worker_threads');
    nodeOs = await import('node:os');
    nodeUrl = await import('node:url');
    nodePath = await import('node:path');
} catch {
    // Browser or restricted runtime: gracefully fall back to sequential execution.
}

function nowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

function resolveModuleUrl(modulePath) {
    if (modulePath instanceof URL) return modulePath.href;
    if (typeof modulePath !== 'string' || !modulePath.trim()) {
        throw new Error('workerModulePath must be a non-empty string or URL');
    }
    if (modulePath.startsWith('file://') || modulePath.startsWith('data:') || modulePath.startsWith('http://') || modulePath.startsWith('https://')) {
        return modulePath;
    }
    if (nodeUrl && nodePath) {
        return nodeUrl.pathToFileURL(nodePath.resolve(modulePath)).href;
    }
    return modulePath;
}

// ============================================================================
// Worker Thread Execution Entrypoint (Self-Worker ESM Pattern)
// ============================================================================

if (nodeWorkerThreads && !nodeWorkerThreads.isMainThread && nodeWorkerThreads.workerData?.__parallelInversePoolWorker) {
    const { parentPort, workerData } = nodeWorkerThreads;
    const workerId = workerData.workerId ?? 0;
    const moduleCache = new Map();

    const loadTaskFn = async (moduleUrl, exportName) => {
        let mod = moduleCache.get(moduleUrl);
        if (!mod) {
            mod = await import(moduleUrl);
            moduleCache.set(moduleUrl, mod);
        }
        const fn = exportName === 'default'
            ? mod.default
            : (mod[exportName] ?? (exportName === 'evaluateCandidate' ? mod.default : undefined));
        if (typeof fn !== 'function') {
            throw new Error(`Worker module "${moduleUrl}" does not export function "${exportName}"`);
        }
        return fn;
    };

    parentPort.on('message', async (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'shutdown') {
            parentPort.close();
            return;
        }
        if (msg.type === 'warmup') {
            try {
                if (msg.moduleUrl) await loadTaskFn(msg.moduleUrl, msg.exportName || 'evaluateCandidate');
                parentPort.postMessage({ id: msg.id, ok: true, workerId, durationMs: 0 });
            } catch (err) {
                parentPort.postMessage({
                    id: msg.id,
                    ok: false,
                    workerId,
                    error: err instanceof Error ? (err.stack || err.message) : String(err),
                });
            }
            return;
        }

        const t0 = nowMs();
        try {
            const fn = await loadTaskFn(msg.moduleUrl, msg.exportName || 'evaluateCandidate');
            const result = await fn(msg.candidate, msg.sharedContext, {
                index: msg.index,
                workerId,
                ...(msg.meta || {}),
            });
            const durationMs = nowMs() - t0;
            parentPort.postMessage({
                id: msg.id,
                index: msg.index,
                ok: true,
                result,
                durationMs,
                workerId,
            });
        } catch (err) {
            const durationMs = nowMs() - t0;
            parentPort.postMessage({
                id: msg.id,
                index: msg.index,
                ok: false,
                durationMs,
                workerId,
                error: err instanceof Error ? (err.stack || err.message) : String(err),
            });
        }
    });
}

// ============================================================================
// Internal Deterministic Math Helpers (for Parallel EKI & Multi-Start)
// ============================================================================

function makeSeededRng(seed = 42) {
    let s = (seed | 0) || 1;
    const next = () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let spare = null;
    next.gaussian = () => {
        if (spare !== null) {
            const v = spare;
            spare = null;
            return v;
        }
        let u = 0;
        while (u <= 1e-12) u = next();
        const v = next();
        const r = Math.sqrt(-2.0 * Math.log(u));
        spare = r * Math.sin(TAU * v);
        return r * Math.cos(TAU * v);
    };
    return next;
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function solveDenseLinearSystem(matrixA, vectorB) {
    const n = vectorB.length;
    if (n === 0) return [];
    const A = new Array(n);
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        A[i] = Float64Array.from(matrixA[i]);
        b[i] = vectorB[i];
    }

    for (let col = 0; col < n; col++) {
        let pivotRow = col;
        let maxAbs = Math.abs(A[col][col]);
        for (let row = col + 1; row < n; row++) {
            const val = Math.abs(A[row][col]);
            if (val > maxAbs) {
                maxAbs = val;
                pivotRow = row;
            }
        }
        if (maxAbs < 1e-15 || !Number.isFinite(maxAbs)) {
            throw new Error(`Parallel EKI singular Gram system at column ${col}`);
        }
        if (pivotRow !== col) {
            const tmpR = A[col]; A[col] = A[pivotRow]; A[pivotRow] = tmpR;
            const tmpB = b[col]; b[col] = b[pivotRow]; b[pivotRow] = tmpB;
        }
        const pivot = A[col][col];
        for (let row = col + 1; row < n; row++) {
            const factor = A[row][col] / pivot;
            if (factor === 0.0) continue;
            A[row][col] = 0.0;
            for (let k = col + 1; k < n; k++) A[row][k] -= factor * A[col][k];
            b[row] -= factor * b[col];
        }
    }

    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let sum = b[i];
        for (let j = i + 1; j < n; j++) sum -= A[i][j] * x[j];
        x[i] = sum / A[i][i];
    }
    return x;
}

function defaultAvailableWorkers() {
    if (!nodeWorkerThreads || !nodeOs) return 1;
    const avail = typeof nodeOs.availableParallelism === 'function'
        ? nodeOs.availableParallelism()
        : (Array.isArray(nodeOs.cpus?.()) ? nodeOs.cpus().length : 1);
    return Math.max(1, Math.min(avail, 16));
}

function extractLossValue(res) {
    if (typeof res === 'number') return Number.isFinite(res) ? res : Infinity;
    if (res && typeof res === 'object') {
        for (const key of ['bestLoss', 'loss', 'totalLoss', 'objective', 'value']) {
            if (typeof res[key] === 'number' && Number.isFinite(res[key])) return res[key];
        }
    }
    return Infinity;
}

// ============================================================================
// ParallelInversePool
// ============================================================================

export class ParallelInversePool {
    /**
     * @param {object} [options]
     * @param {number} [options.numWorkers] - Number of persistent Node worker_threads (default: min(availableParallelism, 16))
     * @param {string|URL|null} [options.workerModulePath] - Default ESM module path exported task functions live in
     * @param {string} [options.exportName='evaluateCandidate'] - Default exported function name in workerModulePath
     * @param {boolean} [options.forceSequential=false] - Force single-thread sequential execution
     * @param {number} [options.minParallelBatchSize=2] - Minimum batch size before dispatching to worker_threads
     */
    constructor({
        numWorkers = null,
        workerModulePath = null,
        exportName = 'evaluateCandidate',
        forceSequential = false,
        minParallelBatchSize = 2,
    } = {}) {
        const defaultCount = defaultAvailableWorkers();
        const requested = numWorkers === null || numWorkers === undefined
            ? defaultCount
            : Math.max(1, Math.floor(Number(numWorkers) || 1));

        this.workerThreadsAvailable = Boolean(nodeWorkerThreads && nodeWorkerThreads.Worker);
        this.forceSequential = Boolean(forceSequential) || !this.workerThreadsAvailable;
        this.numWorkers = this.forceSequential ? 1 : requested;
        this.defaultWorkerModulePath = workerModulePath;
        this.defaultExportName = exportName;
        this.minParallelBatchSize = Math.max(1, Math.floor(minParallelBatchSize));

        this._workers = [];
        this._idleWorkers = [];
        this._taskQueue = [];
        this._nextTaskId = 1;
        this._closed = false;
        this._localModuleCache = new Map();
    }

    get isParallelEnabled() {
        return !this.forceSequential && this.workerThreadsAvailable && this.numWorkers > 1;
    }

    get activeWorkerCount() {
        return this._workers.length;
    }

    /**
     * Eagerly spawn persistent workers (and optionally pre-import default worker module).
     */
    async init({ workerModulePath = this.defaultWorkerModulePath, exportName = this.defaultExportName } = {}) {
        if (this._closed) {
            throw new Error('ParallelInversePool has been closed');
        }
        if (!this.isParallelEnabled) {
            return { mode: 'sequential_fallback', workersSpawned: 0 };
        }
        this._ensureWorkers(this.numWorkers);
        if (workerModulePath) {
            const moduleUrl = resolveModuleUrl(workerModulePath);
            await Promise.all(this._workers.map(slot => this._sendWarmup(slot, moduleUrl, exportName)));
        }
        return { mode: 'worker_threads', workersSpawned: this._workers.length };
    }

    _ensureWorkers(targetCount) {
        const needed = Math.min(this.numWorkers, Math.max(1, targetCount));
        while (this._workers.length < needed) {
            const workerId = this._workers.length;
            const worker = new nodeWorkerThreads.Worker(new URL(import.meta.url), {
                workerData: {
                    __parallelInversePoolWorker: true,
                    workerId,
                },
            });
            // Unref when idle so forgetting close() never hangs exit; ref() when active
            if (typeof worker.unref === 'function') worker.unref();

            const slot = {
                workerId,
                worker,
                busy: false,
                currentTask: null,
            };

            worker.on('message', (msg) => {
                const task = slot.currentTask;
                slot.currentTask = null;
                slot.busy = false;
                if (typeof worker.unref === 'function') worker.unref();
                this._idleWorkers.push(slot);

                if (task) {
                    if (msg && msg.ok) {
                        task.resolve(msg);
                    } else {
                        task.reject(new Error(msg?.error || `Worker ${workerId} task failed`));
                    }
                }
                this._drainQueue();
            });

            worker.on('error', (err) => {
                const task = slot.currentTask;
                slot.currentTask = null;
                slot.busy = false;
                this._removeSlot(slot);
                if (task) task.reject(err);
                this._drainQueue();
            });

            worker.on('exit', (code) => {
                const task = slot.currentTask;
                slot.currentTask = null;
                slot.busy = false;
                this._removeSlot(slot);
                if (task && !this._closed) {
                    task.reject(new Error(`Worker ${workerId} exited unexpectedly with code ${code}`));
                }
            });

            this._workers.push(slot);
            this._idleWorkers.push(slot);
        }
    }

    _removeSlot(slot) {
        const idx = this._workers.indexOf(slot);
        if (idx >= 0) this._workers.splice(idx, 1);
        const idleIdx = this._idleWorkers.indexOf(slot);
        if (idleIdx >= 0) this._idleWorkers.splice(idleIdx, 1);
    }

    _sendWarmup(slot, moduleUrl, exportName) {
        return new Promise((resolve, reject) => {
            const id = this._nextTaskId++;
            const task = {
                payload: { id, type: 'warmup', moduleUrl, exportName },
                resolve,
                reject,
            };
            const idleIdx = this._idleWorkers.indexOf(slot);
            if (!slot.busy && idleIdx >= 0) {
                this._idleWorkers.splice(idleIdx, 1);
                this._dispatchToSlot(slot, task);
            } else {
                this._taskQueue.push(task);
                this._drainQueue();
            }
        });
    }

    _dispatchToSlot(slot, task) {
        slot.busy = true;
        slot.currentTask = task;
        if (typeof slot.worker.ref === 'function') slot.worker.ref();
        slot.worker.postMessage(task.payload);
    }

    _drainQueue() {
        while (this._taskQueue.length > 0 && this._idleWorkers.length > 0) {
            const slot = this._idleWorkers.shift();
            const task = this._taskQueue.shift();
            this._dispatchToSlot(slot, task);
        }
    }

    _submitWorkerTask(payload) {
        return new Promise((resolve, reject) => {
            if (this._closed) {
                reject(new Error('ParallelInversePool has been closed'));
                return;
            }
            this._taskQueue.push({ payload, resolve, reject });
            this._drainQueue();
        });
    }

    async _loadLocalTaskFn(moduleUrl, exportName) {
        let mod = this._localModuleCache.get(moduleUrl);
        if (!mod) {
            mod = await import(moduleUrl);
            this._localModuleCache.set(moduleUrl, mod);
        }
        const fn = exportName === 'default'
            ? mod.default
            : (mod[exportName] ?? (exportName === 'evaluateCandidate' ? mod.default : undefined));
        if (typeof fn !== 'function') {
            throw new Error(`Module "${moduleUrl}" does not export function "${exportName}"`);
        }
        return fn;
    }

    /**
     * Evaluate a batch of candidates across persistent worker threads (or graceful sequential fallback).
     * Guarantees exact index-ordered results and reports measured parallel speedup metrics.
     */
    async evaluateBatch(candidates, sharedContext = {}, options = {}) {
        if (this._closed) {
            throw new Error('ParallelInversePool has been closed');
        }
        if (!Array.isArray(candidates)) {
            throw new Error('evaluateBatch requires candidates array');
        }
        const count = candidates.length;
        if (count === 0) {
            return {
                results: [],
                wallTimeMs: 0,
                serialTimeMs: 0,
                speedup: 1,
                workersUsed: 0,
                mode: this.isParallelEnabled ? 'worker_threads' : 'sequential_fallback',
                taskCount: 0,
                perTaskDurationMs: [],
            };
        }

        const workerModulePath = options.workerModulePath ?? this.defaultWorkerModulePath;
        const exportName = options.exportName ?? this.defaultExportName;
        const evaluateFn = options.evaluateFn ?? null;
        const minBatch = options.minParallelBatchSize ?? this.minParallelBatchSize;
        const meta = options.meta ?? {};

        const useWorkers =
            this.isParallelEnabled &&
            !evaluateFn &&
            Boolean(workerModulePath) &&
            count >= minBatch;

        if (!useWorkers) {
            // Graceful single-thread sequential fallback
            let fn = evaluateFn;
            if (!fn) {
                if (!workerModulePath) {
                    throw new Error('evaluateBatch requires either workerModulePath or evaluateFn');
                }
                const moduleUrl = resolveModuleUrl(workerModulePath);
                fn = await this._loadLocalTaskFn(moduleUrl, exportName);
            }

            const results = new Array(count);
            const perTaskDurationMs = new Array(count);
            const tWall0 = nowMs();
            let serialTimeMs = 0.0;

            for (let i = 0; i < count; i++) {
                const t0 = nowMs();
                results[i] = await fn(candidates[i], sharedContext, { index: i, workerId: 0, ...meta });
                const dt = nowMs() - t0;
                perTaskDurationMs[i] = dt;
                serialTimeMs += dt;
            }
            const wallTimeMs = Math.max(1e-6, nowMs() - tWall0);
            return {
                results,
                wallTimeMs,
                serialTimeMs,
                speedup: serialTimeMs / wallTimeMs,
                workersUsed: 1,
                mode: 'sequential_fallback',
                taskCount: count,
                perTaskDurationMs,
            };
        }

        // Parallel dispatch over persistent worker_threads
        const moduleUrl = resolveModuleUrl(workerModulePath);
        this._ensureWorkers(Math.min(this.numWorkers, count));

        const results = new Array(count);
        const perTaskDurationMs = new Array(count);
        const usedWorkerIds = new Set();
        const tWall0 = nowMs();

        const promises = new Array(count);
        for (let i = 0; i < count; i++) {
            const id = this._nextTaskId++;
            promises[i] = this._submitWorkerTask({
                id,
                type: 'task',
                index: i,
                moduleUrl,
                exportName,
                candidate: candidates[i],
                sharedContext,
                meta,
            }).then((msg) => {
                results[msg.index] = msg.result;
                perTaskDurationMs[msg.index] = msg.durationMs;
                usedWorkerIds.add(msg.workerId);
            });
        }

        await Promise.all(promises);
        const wallTimeMs = Math.max(1e-6, nowMs() - tWall0);
        let serialTimeMs = 0.0;
        for (let i = 0; i < count; i++) serialTimeMs += perTaskDurationMs[i];

        return {
            results,
            wallTimeMs,
            serialTimeMs,
            speedup: serialTimeMs / wallTimeMs,
            workersUsed: usedWorkerIds.size,
            mode: 'worker_threads',
            taskCount: count,
            perTaskDurationMs,
        };
    }

    /**
     * Run genuine multi-core parallel multi-start inverse optimization.
     * Each start in `starts` is dispatched to a worker executing `exportName` in `workerModulePath`.
     */
    async runParallelMultiStart({
        starts,
        workerModulePath = this.defaultWorkerModulePath,
        exportName = 'runLocalOptimization',
        sharedContext = {},
        evaluateFn = null,
        compareFn = null,
    }) {
        if (!Array.isArray(starts) || starts.length === 0) {
            throw new Error('runParallelMultiStart requires a non-empty starts array');
        }

        const batch = await this.evaluateBatch(starts, sharedContext, {
            workerModulePath,
            exportName,
            evaluateFn,
            meta: { stage: 'multi_start' },
        });

        let bestIndex = 0;
        let bestLoss = extractLossValue(batch.results[0]);
        for (let i = 1; i < batch.results.length; i++) {
            const res = batch.results[i];
            if (typeof compareFn === 'function') {
                if (compareFn(res, batch.results[bestIndex]) < 0) {
                    bestIndex = i;
                    bestLoss = extractLossValue(res);
                }
            } else {
                const loss = extractLossValue(res);
                if (loss < bestLoss) {
                    bestIndex = i;
                    bestLoss = loss;
                }
            }
        }

        const best = batch.results[bestIndex];
        return {
            method: 'parallel_multi_start',
            best,
            bestIndex,
            bestLoss,
            bestVector: best?.bestVector ?? best?.vector ?? starts[bestIndex],
            bestParams: best?.bestParams ?? best?.params ?? null,
            starts: batch.results,
            metrics: {
                wallTimeMs: batch.wallTimeMs,
                serialTimeMs: batch.serialTimeMs,
                speedup: batch.speedup,
                workersUsed: batch.workersUsed,
                mode: batch.mode,
                taskCount: batch.taskCount,
            },
        };
    }

    /**
     * Run genuine multi-core parallel Ensemble Kalman Inversion (EKI) over `iterations`.
     * At every iteration, all ensemble members are evaluated concurrently across worker threads,
     * followed by the exact Woodbury dual ensemble Kalman update with bounds projection.
     */
    async runParallelEnsembleKalman({
        ensemble,
        iterations = 10,
        workerModulePath = this.defaultWorkerModulePath,
        exportName = 'evaluateEnsembleMember',
        sharedContext = {},
        evaluateFn = null,
        bounds = null,
        obsVector = null,
        obsSigma = 1.0,
        inflationAlpha = null,
        perturbObservations = true,
        seed = 42,
    }) {
        if (!Array.isArray(ensemble) || ensemble.length < 2) {
            throw new Error('runParallelEnsembleKalman requires an ensemble array with at least 2 members');
        }
        const J = ensemble.length;
        const dim = ensemble[0].length;
        const nIter = Math.max(1, Math.floor(iterations));
        const rng = makeSeededRng(seed);

        const lower = new Float64Array(dim);
        const upper = new Float64Array(dim);
        for (let i = 0; i < dim; i++) {
            lower[i] = bounds && bounds[i] ? Number(bounds[i][0]) : -Infinity;
            upper[i] = bounds && bounds[i] ? Number(bounds[i][1]) : Infinity;
        }

        let currentEnsemble = ensemble.map(vec =>
            Array.from({ length: dim }, (_, i) => clamp(Number(vec[i]), lower[i], upper[i]))
        );

        const alpha = inflationAlpha ?? Math.max(1.0, nIter * 0.25);
        let bestVector = [...currentEnsemble[0]];
        let bestLoss = Infinity;
        let totalSerialTimeMs = 0.0;
        let totalWallTimeMs = 0.0;
        let maxWorkersUsed = 1;
        let modeUsed = 'sequential_fallback';
        let evaluations = 0;
        const history = [];

        const extractNormalizedResidual = (res) => {
            if (Array.isArray(res) || ArrayBuffer.isView(res)) {
                if (obsVector) {
                    const m = Math.min(res.length, obsVector.length);
                    const r = new Array(m);
                    for (let i = 0; i < m; i++) {
                        const sig = Array.isArray(obsSigma) ? obsSigma[i] : obsSigma;
                        r[i] = (Number(res[i]) - Number(obsVector[i])) / Math.max(1e-12, sig);
                    }
                    return r;
                }
                return Array.from(res, Number);
            }
            if (res && typeof res === 'object') {
                if (res.residual) return Array.from(res.residual, Number);
                if (res.r) return Array.from(res.r, Number);
                if (res.prediction && obsVector) {
                    const pred = res.prediction;
                    const m = Math.min(pred.length, obsVector.length);
                    const r = new Array(m);
                    for (let i = 0; i < m; i++) {
                        const sig = Array.isArray(obsSigma) ? obsSigma[i] : obsSigma;
                        r[i] = (Number(pred[i]) - Number(obsVector[i])) / Math.max(1e-12, sig);
                    }
                    return r;
                }
            }
            throw new Error('Parallel EKI worker must return residual array, { residual }, { r }, or { prediction } (+ obsVector)');
        };

        const tAll0 = nowMs();

        for (let iter = 0; iter < nIter; iter++) {
            const batch = await this.evaluateBatch(
                currentEnsemble,
                { ...sharedContext, iteration: iter },
                { workerModulePath, exportName, evaluateFn, meta: { stage: 'eki', iteration: iter } }
            );
            evaluations += batch.taskCount;
            totalSerialTimeMs += batch.serialTimeMs;
            totalWallTimeMs += batch.wallTimeMs;
            if (batch.workersUsed > maxWorkersUsed) maxWorkersUsed = batch.workersUsed;
            if (batch.mode === 'worker_threads') modeUsed = 'worker_threads';

            const G = new Array(J);
            let iterBestLoss = Infinity;
            let iterMeanLoss = 0.0;

            for (let j = 0; j < J; j++) {
                const r = extractNormalizedResidual(batch.results[j]);
                G[j] = r;
                let loss = 0.0;
                for (let k = 0; k < r.length; k++) loss += 0.5 * r[k] * r[k];
                iterMeanLoss += loss;
                if (loss < iterBestLoss) iterBestLoss = loss;
                if (loss < bestLoss) {
                    bestLoss = loss;
                    bestVector = [...currentEnsemble[j]];
                }
            }
            iterMeanLoss /= J;
            history.push({
                iteration: iter,
                bestLoss: iterBestLoss,
                meanLoss: iterMeanLoss,
                wallTimeMs: batch.wallTimeMs,
                serialTimeMs: batch.serialTimeMs,
                speedup: batch.speedup,
                workersUsed: batch.workersUsed,
            });

            const m = G[0].length;
            const meanTheta = new Array(dim).fill(0);
            const meanG = new Array(m).fill(0);
            for (let j = 0; j < J; j++) {
                for (let i = 0; i < dim; i++) meanTheta[i] += currentEnsemble[j][i];
                for (let k = 0; k < m; k++) meanG[k] += G[j][k];
            }
            for (let i = 0; i < dim; i++) meanTheta[i] /= J;
            for (let k = 0; k < m; k++) meanG[k] /= J;

            const aTheta = Array.from({ length: dim }, (_, i) =>
                Array.from({ length: J }, (__, j) => currentEnsemble[j][i] - meanTheta[i])
            );
            const aG = Array.from({ length: m }, (_, k) =>
                Array.from({ length: J }, (__, j) => G[j][k] - meanG[k])
            );

            // Woodbury dual Gram matrix in J x J ensemble space
            const reg = (J - 1) * alpha;
            const gram = Array.from({ length: J }, () => new Array(J).fill(0));
            for (let a = 0; a < J; a++) {
                for (let b = a; b < J; b++) {
                    let s = 0.0;
                    for (let k = 0; k < m; k++) s += aG[k][a] * aG[k][b];
                    gram[a][b] = gram[b][a] = s + (a === b ? reg : 0.0);
                }
            }

            // Zero-mean perturbed observations
            const eps = Array.from({ length: J }, () =>
                perturbObservations
                    ? Array.from({ length: m }, () => Math.sqrt(alpha) * rng.gaussian())
                    : new Array(m).fill(0)
            );
            if (perturbObservations) {
                for (let k = 0; k < m; k++) {
                    let muEps = 0.0;
                    for (let j = 0; j < J; j++) muEps += eps[j][k];
                    muEps /= J;
                    for (let j = 0; j < J; j++) eps[j][k] -= muEps;
                }
            }

            const nextEnsemble = new Array(J);
            for (let j = 0; j < J; j++) {
                const rhs = new Array(J).fill(0);
                for (let a = 0; a < J; a++) {
                    let s = 0.0;
                    for (let k = 0; k < m; k++) s += aG[k][a] * (eps[j][k] - G[j][k]);
                    rhs[a] = s;
                }
                const w = solveDenseLinearSystem(gram, rhs);
                const updated = new Array(dim);
                for (let i = 0; i < dim; i++) {
                    let delta = 0.0;
                    for (let a = 0; a < J; a++) delta += aTheta[i][a] * w[a];
                    updated[i] = clamp(currentEnsemble[j][i] + delta, lower[i], upper[i]);
                }
                nextEnsemble[j] = updated;
            }
            currentEnsemble = nextEnsemble;
        }

        // Compute final ensemble mean, covariance, and evaluate ensemble mean
        const ensembleMean = new Array(dim).fill(0);
        for (let j = 0; j < J; j++) {
            for (let i = 0; i < dim; i++) ensembleMean[i] += currentEnsemble[j][i];
        }
        for (let i = 0; i < dim; i++) ensembleMean[i] /= J;

        const meanBatch = await this.evaluateBatch(
            [ensembleMean],
            { ...sharedContext, iteration: nIter },
            { workerModulePath, exportName, evaluateFn, minParallelBatchSize: 2 }
        );
        evaluations += 1;
        const meanR = extractNormalizedResidual(meanBatch.results[0]);
        let meanLoss = 0.0;
        for (let k = 0; k < meanR.length; k++) meanLoss += 0.5 * meanR[k] * meanR[k];
        if (meanLoss < bestLoss) {
            bestLoss = meanLoss;
            bestVector = [...ensembleMean];
        }

        const ensembleCovariance = Array.from({ length: dim }, () => new Array(dim).fill(0));
        for (let j = 0; j < J; j++) {
            for (let i = 0; i < dim; i++) {
                const di = currentEnsemble[j][i] - ensembleMean[i];
                for (let k = i; k < dim; k++) {
                    ensembleCovariance[i][k] += di * (currentEnsemble[j][k] - ensembleMean[k]);
                }
            }
        }
        for (let i = 0; i < dim; i++) {
            for (let k = i; k < dim; k++) {
                ensembleCovariance[i][k] /= Math.max(1, J - 1);
                ensembleCovariance[k][i] = ensembleCovariance[i][k];
            }
        }
        const ensembleStd = Array.from({ length: dim }, (_, i) => Math.sqrt(Math.max(0.0, ensembleCovariance[i][i])));
        const overallWallMs = Math.max(1e-6, nowMs() - tAll0);

        return {
            method: 'parallel_ensemble_kalman',
            bestVector,
            bestLoss,
            ensembleMean,
            ensembleStd,
            ensembleCovariance,
            ensemble: currentEnsemble,
            iterations: nIter,
            evaluations,
            history,
            metrics: {
                wallTimeMs: overallWallMs,
                batchWallTimeMs: totalWallTimeMs,
                serialTimeMs: totalSerialTimeMs,
                speedup: totalSerialTimeMs / Math.max(1e-6, totalWallTimeMs),
                overallSpeedup: totalSerialTimeMs / overallWallMs,
                workersUsed: maxWorkersUsed,
                mode: modeUsed,
            },
        };
    }

    /**
     * Terminate all persistent workers cleanly so no open handles remain.
     */
    async close() {
        if (this._closed) return;
        this._closed = true;

        while (this._taskQueue.length > 0) {
            const t = this._taskQueue.shift();
            t.reject(new Error('ParallelInversePool closed before task started'));
        }

        const slots = [...this._workers];
        this._workers = [];
        this._idleWorkers = [];

        await Promise.all(
            slots.map(async (slot) => {
                if (slot.currentTask) {
                    slot.currentTask.reject(new Error('ParallelInversePool closed while task was running'));
                    slot.currentTask = null;
                }
                try {
                    slot.worker.postMessage({ type: 'shutdown' });
                } catch {
                    // ignore if already closing
                }
                try {
                    await slot.worker.terminate();
                } catch {
                    // ignore terminate error
                }
            })
        );
    }
}
