/**
 * Unified Save -> Manifest -> Reverse Dependency Graph -> Consumer/Thumbnail Trigger Engine.
 *
 * Pure and deterministic (zero DOM, zero Node builtins, pure ASCII): runs identically in the browser workbench,
 * the local host, and Cloudflare Workers.
 *
 * Every file save (code-as-data module OR ordinary file like .png/.mp4/.csv/.md) flows through `onFileSaved`:
 *   1. Indexes the file's ModuleManifest (defaultKind, named exports, deps, depImports, sourceHash).
 *   2. Updates forward and reverse dependency edges (`target -> dependent[]` and `target#export -> dependent[]`)
 *      with NO artificial 12-dependency ceiling.
 *   3. Computes cycle-safe transitive invalidations across all reverse dependents.
 *   4. Dispatches matching consumers according to execution policy ('eager' | 'debounced' | 'on-demand'):
 *      - Built-in `thumbnail` consumer: always subscribed to any file whose value kind has a thumbnail renderer
 *        (`thumbnailMode !== 'none'`), using 'eager' for cheap plain/image interactive saves, 'debounced' for
 *        interactive code/3D/browser saves, and 'on-demand' for high-frequency 'stream-append' / 'batch' writes.
 *      - Built-in `dependents` consumer: propagates invalidation transitively to reverse dependents.
 *      - Built-in `surfaces` consumer: notifies open UX surfaces subscribed to the file or its dependencies.
 */
import { extractModuleManifest, valueKindById } from './value-kinds.js';

const IMPLICIT_EXTS = Object.freeze(['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.py', '.rs']);

/** Normalize a file path or address for consistent graph keys. */
export function normalizeArtifactPath(filePath) {
    const raw = String(filePath ?? '').trim().replace(/\\/g, '/');
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw))
        return raw.replace(/\/+$/, '');
    return raw.replace(/^\/+/, '').replace(/\/+$/, '');
}

/** Candidate keys that an extensionless import specifier (e.g. 'dir/part') or explicit path ('dir/part.tsx') can match. */
function candidateTargetKeys(path) {
    const p = normalizeArtifactPath(path);
    if (!p) return [];
    const keys = [p];
    const base = p.split('/').pop() ?? '';
    // If path has a known code extension, also index its extensionless stem so `import ... from './part'` matches `part.tsx`!
    for (const ext of IMPLICIT_EXTS) {
        if (base.length > ext.length && p.endsWith(ext)) {
            keys.push(p.slice(0, -ext.length));
            break;
        }
    }
    return keys;
}

/**
 * Determine the smart thumbnail execution policy for a file save:
 *   - 'stream-append' | 'batch' -> 'on-demand' (never burns Cloudflare Browser Rendering on high-frequency writes)
 *   - thumbnailMode === 'none' -> null (no thumbnail renderer for this kind)
 *   - thumbnailMode === 'plain' -> 'eager' (cheap inline SVG/text preview)
 *   - ordinary non-code image ('media.image') on interactive save -> 'eager'
 *   - interactive code/3D/browser/solids saves -> 'debounced'
 */
export function thumbnailPolicyFor(manifest, reason = 'interactive') {
    const vk = manifest?.defaultKind ? valueKindById(manifest.defaultKind) : null;
    const mode = vk?.thumbnailMode ?? 'none';
    if (mode === 'none')
        return null;
    if (reason === 'stream-append' || reason === 'batch')
        return 'on-demand';
    if (mode === 'plain')
        return 'eager';
    if (!manifest.isCodeAsData && manifest.defaultKind === 'media.image')
        return 'eager';
    return 'debounced';
}

function decodeSource(source, bytes) {
    if (typeof source === 'string')
        return source;
    if (!bytes)
        return undefined;
    try {
        const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        // Quick binary guard: if first 8 KiB contains NUL, do not decode as source text.
        const head = view.subarray(0, 8192);
        for (let i = 0; i < head.length; i++)
            if (head[i] === 0) return undefined;
        return new TextDecoder('utf-8', { fatal: false }).decode(view);
    } catch {
        return undefined;
    }
}

/**
 * Unified artifact manifest index, reverse dependency graph, and consumer trigger coordinator.
 */
export class ArtifactConsumerGraph {
    constructor({
        includeBuiltins = true,
        debounceMs = 250,
        onThumbnail = null,
        onDependentInvalidated = null,
        onSurfaceNotify = null,
    } = {}) {
        /** @type {Map<string, import('./value-kinds.js').ModuleManifest>} */
        this.manifests = new Map();
        /** @type {Map<string, Set<string>>} file -> dependency target keys */
        this.forwardDeps = new Map();
        /** @type {Map<string, Map<string, Set<string>>>} file -> target key -> imported symbol names */
        this.forwardSymbols = new Map();
        /** @type {Map<string, Set<string>>} target key (path or stem) -> dependent files */
        this.reverseDeps = new Map();
        /** @type {Map<string, Set<string>>} `${targetKey}#${exportName}` -> dependent files */
        this.reverseExportDeps = new Map();
        /** @type {Map<string, any>} consumer id -> consumer descriptor */
        this.consumers = new Map();
        /** @type {Map<string, { timer: any, event: any, consumer: any }>} */
        this.pendingDebounces = new Map();
        /** @type {Map<string, { consumerId: string, event: any }>} */
        this.deferredQueue = new Map();
        /** @type {Map<string, Set<Function>>} subscribed UX surface callbacks by path (or '*' for global) */
        this.surfaceListeners = new Map();

        this.defaultDebounceMs = debounceMs;
        this._hooks = { onThumbnail, onDependentInvalidated, onSurfaceNotify };

        if (includeBuiltins)
            this._registerBuiltinConsumers();
    }

    _registerBuiltinConsumers() {
        // 1. Thumbnail consumer: ALWAYS subscribed to every file whose value kind has a thumbnail renderer.
        this.registerConsumer({
            id: 'thumbnail',
            acceptsAll: true,
            policy: 'debounced',
            debounceMs: this.defaultDebounceMs,
            resolvePolicy: event => thumbnailPolicyFor(event.manifest, event.reason),
            run: event => {
                this._hooks.onThumbnail?.(event);
            },
        });

        // 2. Dependents consumer: propagates transitive invalidations to downstream consumers of default & named exports.
        this.registerConsumer({
            id: 'dependents',
            acceptsAll: true,
            policy: 'eager',
            run: event => {
                if (event.invalidatedPaths.length)
                    this._hooks.onDependentInvalidated?.(event);
            },
        });

        // 3. Surfaces consumer: notifies open UX surfaces / panes subscribed to the file or its dependencies.
        this.registerConsumer({
            id: 'surfaces',
            acceptsAll: true,
            policy: 'eager',
            run: event => {
                const notified = new Set();
                const targets = [event.path, ...event.invalidatedPaths];
                for (const t of targets) {
                    const listeners = this.surfaceListeners.get(t);
                    if (listeners)
                        for (const fn of [...listeners]) {
                            if (notified.has(fn)) continue;
                            notified.add(fn);
                            fn(event);
                        }
                }
                const globalListeners = this.surfaceListeners.get('*');
                if (globalListeners)
                    for (const fn of [...globalListeners]) {
                        if (notified.has(fn)) continue;
                        notified.add(fn);
                        fn(event);
                    }
                this._hooks.onSurfaceNotify?.(event);
            },
        });
    }

    /** Subscribe a UX surface callback to a specific path (or '*' for all saves). Returns unsubscribe fn. */
    subscribeSurface(pathOrWildcard, listener) {
        const key = pathOrWildcard === '*' ? '*' : normalizeArtifactPath(pathOrWildcard);
        let set = this.surfaceListeners.get(key);
        if (!set) {
            set = new Set();
            this.surfaceListeners.set(key, set);
        }
        set.add(listener);
        return () => {
            set.delete(listener);
            if (!set.size) this.surfaceListeners.delete(key);
        };
    }

    /** Register (or replace) a consumer in the unified trigger pipeline. */
    registerConsumer({ id, acceptsKinds = [], acceptsAll = false, policy = 'eager', debounceMs = this.defaultDebounceMs, resolvePolicy = null, run }) {
        if (!id || typeof id !== 'string')
            throw Error('consumer requires a string id');
        if (typeof run !== 'function')
            throw Error(`consumer ${id} requires a run(event) function`);
        if (!['eager', 'debounced', 'on-demand'].includes(policy))
            throw Error(`consumer ${id}: policy must be eager, debounced, or on-demand`);
        this.consumers.set(id, {
            id,
            acceptsKinds: new Set(acceptsKinds),
            acceptsAll: !!acceptsAll,
            policy,
            debounceMs,
            resolvePolicy,
            run,
        });
        return id;
    }

    /** Unregister a consumer by id and clear any pending debounced work for it. */
    unregisterConsumer(id) {
        this.consumers.delete(id);
        for (const [k, entry] of [...this.pendingDebounces]) {
            if (entry.consumer.id === id) {
                if (entry.timer) clearTimeout(entry.timer);
                this.pendingDebounces.delete(k);
            }
        }
        for (const [k, entry] of [...this.deferredQueue])
            if (entry.consumerId === id) this.deferredQueue.delete(k);
    }

    /** Index (or re-index) a file, updating its ModuleManifest and forward/reverse dependency edges. */
    indexFile({ path, source, bytes, mime = '', evalGraph = null, updatedAt = null, size = null }) {
        const key = normalizeArtifactPath(path);
        const text = decodeSource(source, bytes);
        const manifest = extractModuleManifest(text, key, evalGraph, { mime });
        const enriched = Object.freeze({
            ...manifest,
            ...(updatedAt !== null ? { updatedAt } : {}),
            ...(size !== null ? { size } : {}),
        });

        // Remove previous forward & reverse edges for this file before adding updated ones.
        this._clearEdgesFor(key);
        this.manifests.set(key, enriched);

        const fwd = new Set();
        const fwdSyms = new Map();
        for (const imp of enriched.depImports ?? []) {
            const target = normalizeArtifactPath(imp.target);
            if (!target || target === key) continue;
            fwd.add(target);
            let symSet = fwdSyms.get(target);
            if (!symSet) {
                symSet = new Set();
                fwdSyms.set(target, symSet);
            }
            for (const sym of imp.symbols?.length ? imp.symbols : ['*'])
                symSet.add(sym);
        }
        // Also ensure any entry in manifest.deps is present even if depImports was empty.
        for (const dep of enriched.deps ?? []) {
            const target = normalizeArtifactPath(dep);
            if (!target || target === key || fwd.has(target)) continue;
            fwd.add(target);
            fwdSyms.set(target, new Set(['*']));
        }

        if (fwd.size) {
            this.forwardDeps.set(key, fwd);
            this.forwardSymbols.set(key, fwdSyms);
            for (const target of fwd) {
                // Index reverse edges under both exact target path and stem (if target has extension).
                for (const alias of candidateTargetKeys(target)) {
                    let rev = this.reverseDeps.get(alias);
                    if (!rev) {
                        rev = new Set();
                        this.reverseDeps.set(alias, rev);
                    }
                    rev.add(key);

                    const syms = fwdSyms.get(target);
                    if (syms) {
                        for (const sym of syms) {
                            const expKey = `${alias}#${sym}`;
                            let expRev = this.reverseExportDeps.get(expKey);
                            if (!expRev) {
                                expRev = new Set();
                                this.reverseExportDeps.set(expKey, expRev);
                            }
                            expRev.add(key);
                        }
                    }
                }
            }
        }

        return enriched;
    }

    /** Remove a file from the index and reverse dependency graph. Returns directly invalidated dependents. */
    removeFile(path) {
        const key = normalizeArtifactPath(path);
        const affected = this.dependentsOf(key, { transitive: true });
        this._clearEdgesFor(key);
        this.manifests.delete(key);
        return affected;
    }

    _clearEdgesFor(key) {
        const oldFwd = this.forwardDeps.get(key);
        const oldSyms = this.forwardSymbols.get(key);
        if (oldFwd) {
            for (const target of oldFwd) {
                for (const alias of candidateTargetKeys(target)) {
                    const rev = this.reverseDeps.get(alias);
                    if (rev) {
                        rev.delete(key);
                        if (!rev.size) this.reverseDeps.delete(alias);
                    }
                    const syms = oldSyms?.get(target);
                    if (syms) {
                        for (const sym of syms) {
                            const expKey = `${alias}#${sym}`;
                            const expRev = this.reverseExportDeps.get(expKey);
                            if (expRev) {
                                expRev.delete(key);
                                if (!expRev.size) this.reverseExportDeps.delete(expKey);
                            }
                        }
                    }
                }
            }
            this.forwardDeps.delete(key);
            this.forwardSymbols.delete(key);
        }
    }

    /** Return the indexed ModuleManifest for `path`, or null. */
    getManifest(path) {
        return this.manifests.get(normalizeArtifactPath(path)) ?? null;
    }

    /** Return direct (or transitive, cycle-safe) dependencies of `path`. */
    dependenciesOf(path, { transitive = false } = {}) {
        const start = normalizeArtifactPath(path);
        const visited = new Set([start]);
        const result = [];
        const queue = [start];
        while (queue.length) {
            const curr = queue.shift();
            const deps = this.forwardDeps.get(curr);
            if (!deps) continue;
            for (const dep of deps) {
                // Prefer the indexed canonical path if a stem matched an indexed file.
                const canonical = this._resolveIndexedPath(dep);
                if (visited.has(canonical)) continue;
                visited.add(canonical);
                result.push(canonical);
                if (transitive) queue.push(canonical);
            }
        }
        return result;
    }

    _resolveIndexedPath(target) {
        if (this.manifests.has(target)) return target;
        for (const ext of IMPLICIT_EXTS) {
            const cand = `${target}${ext}`;
            if (this.manifests.has(cand)) return cand;
        }
        return target;
    }

    /**
     * Direct reverse dependents of `path`, optionally filtered to specific changed export names.
     * Wildcard (`*`) importers always match.
     */
    _directDependentsOf(path, changedExports = null) {
        const out = new Set();
        const keys = candidateTargetKeys(path);
        if (!changedExports || !changedExports.length) {
            for (const k of keys) {
                const rev = this.reverseDeps.get(k);
                if (rev) for (const dep of rev) out.add(dep);
            }
            return out;
        }
        const wanted = [...changedExports, '*'];
        for (const k of keys) {
            for (const sym of wanted) {
                const expRev = this.reverseExportDeps.get(`${k}#${sym}`);
                if (expRev) for (const dep of expRev) out.add(dep);
            }
        }
        return out;
    }

    /**
     * Cycle-safe BFS of files that depend on `path` (or a specific `exportName` of `path`).
     * Never includes `path` itself even when cycles exist (`A -> B -> A`).
     */
    dependentsOf(path, { exportName = null, changedExports = null, transitive = true } = {}) {
        const start = normalizeArtifactPath(path);
        const visited = new Set([start]);
        const result = [];
        const filterExports = exportName ? [exportName] : changedExports;
        const firstHop = this._directDependentsOf(start, filterExports);
        const queue = [];
        for (const dep of firstHop) {
            if (visited.has(dep)) continue;
            visited.add(dep);
            result.push(dep);
            if (transitive) queue.push(dep);
        }
        while (queue.length) {
            const curr = queue.shift();
            const next = this._directDependentsOf(curr, null);
            for (const dep of next) {
                if (visited.has(dep)) continue;
                visited.add(dep);
                result.push(dep);
                queue.push(dep);
            }
        }
        return result;
    }

    /** Whether consumer `c` accepts a file save with `manifest`. */
    _consumerMatches(consumer, manifest) {
        if (consumer.acceptsAll)
            return true;
        if (manifest.defaultKind && consumer.acceptsKinds.has(manifest.defaultKind))
            return true;
        for (const exp of Object.values(manifest.exports ?? {}))
            if (exp?.kind && consumer.acceptsKinds.has(exp.kind))
                return true;
        return false;
    }

    /**
     * Unified save trigger entrypoint:
     *   1. Re-indexes the saved file's manifest and forward/reverse dependency graph edges.
     *   2. Computes cycle-safe transitive invalidations across all dependents.
     *   3. Dispatches matching consumers according to policy ('eager' | 'debounced' | 'on-demand').
     */
    onFileSaved({
        path,
        source,
        bytes,
        mime = '',
        evalGraph = null,
        reason = 'interactive',
        updatedAt = null,
        size = null,
        changedExports = null,
    }) {
        const key = normalizeArtifactPath(path);
        const previousManifest = this.manifests.get(key) ?? null;
        const manifest = this.indexFile({ path: key, source, bytes, mime, evalGraph, updatedAt, size });

        // Transitive cycle-safe reverse dependent invalidation (default & named exports).
        const invalidatedPaths = this.dependentsOf(key, { changedExports, transitive: true });

        // Compute which paths in the blast radius have a thumbnail renderer.
        const thumbnailPaths = [];
        if (thumbnailPolicyFor(manifest, reason) !== null)
            thumbnailPaths.push(key);
        for (const depPath of invalidatedPaths) {
            const depManifest = this.manifests.get(depPath);
            if (depManifest && thumbnailPolicyFor(depManifest, reason) !== null)
                thumbnailPaths.push(depPath);
        }

        const event = Object.freeze({
            path: key,
            reason,
            manifest,
            previousManifest,
            invalidatedPaths: Object.freeze([...invalidatedPaths]),
            thumbnailPaths: Object.freeze(thumbnailPaths),
            at: Date.now(),
        });

        const triggeredConsumers = [];
        const deferredConsumers = [];

        for (const consumer of this.consumers.values()) {
            if (!this._consumerMatches(consumer, manifest))
                continue;

            let effectivePolicy = consumer.policy;
            if (typeof consumer.resolvePolicy === 'function') {
                const resolved = consumer.resolvePolicy(event);
                if (resolved === null) {
                    // For thumbnail consumer: even if saved file itself has no thumbnail (e.g. helper library),
                    // downstream dependents with thumbnails MUST still be invalidated!
                    if (consumer.id === 'thumbnail' && thumbnailPaths.length > 0)
                        effectivePolicy = (reason === 'stream-append' || reason === 'batch') ? 'on-demand' : 'debounced';
                    else
                        continue;
                } else {
                    effectivePolicy = resolved;
                }
            }

            if (effectivePolicy === 'eager') {
                consumer.run(event);
                triggeredConsumers.push({
                    id: consumer.id,
                    policy: 'eager',
                    executed: true,
                    paths: consumer.id === 'thumbnail' ? thumbnailPaths : [key, ...invalidatedPaths],
                });
            } else if (effectivePolicy === 'debounced') {
                const debounceKey = `${consumer.id}\0${key}`;
                const existing = this.pendingDebounces.get(debounceKey);
                if (existing?.timer) clearTimeout(existing.timer);
                const delay = Math.max(0, Number(consumer.debounceMs ?? this.defaultDebounceMs) || 0);
                let timer = null;
                if (delay > 0) {
                    timer = setTimeout(() => {
                        this.pendingDebounces.delete(debounceKey);
                        consumer.run(event);
                    }, delay);
                    timer.unref?.();
                } else {
                    consumer.run(event);
                }
                if (timer)
                    this.pendingDebounces.set(debounceKey, { timer, event, consumer });
                triggeredConsumers.push({
                    id: consumer.id,
                    policy: 'debounced',
                    scheduled: delay > 0,
                    executed: delay === 0,
                    debounceMs: delay,
                    paths: consumer.id === 'thumbnail' ? thumbnailPaths : [key, ...invalidatedPaths],
                });
            } else if (effectivePolicy === 'on-demand') {
                const deferKey = `${consumer.id}\0${key}`;
                this.deferredQueue.set(deferKey, { consumerId: consumer.id, event });
                deferredConsumers.push({
                    id: consumer.id,
                    policy: 'on-demand',
                    reason,
                    paths: consumer.id === 'thumbnail' ? thumbnailPaths : [key, ...invalidatedPaths],
                });
            }
        }

        return {
            manifest,
            invalidatedPaths,
            triggeredConsumers,
            deferredConsumers,
        };
    }

    /** Immediately execute and clear all pending debounced consumer triggers. */
    flushDebounced() {
        const flushed = [];
        for (const [k, entry] of [...this.pendingDebounces]) {
            if (entry.timer) clearTimeout(entry.timer);
            this.pendingDebounces.delete(k);
            entry.consumer.run(entry.event);
            flushed.push({ id: entry.consumer.id, path: entry.event.path });
        }
        return flushed;
    }

    /** Drain on-demand deferred consumer triggers (optionally filtered to one path). */
    runDeferred(path = null) {
        const filterKey = path ? normalizeArtifactPath(path) : null;
        const ran = [];
        for (const [k, entry] of [...this.deferredQueue]) {
            if (filterKey && entry.event.path !== filterKey && !entry.event.invalidatedPaths.includes(filterKey))
                continue;
            this.deferredQueue.delete(k);
            const consumer = this.consumers.get(entry.consumerId);
            if (consumer) {
                consumer.run(entry.event);
                ran.push({ id: consumer.id, path: entry.event.path });
            }
        }
        return ran;
    }

    /** Cancel all pending timers cleanly (call in test teardown / shutdown). */
    dispose() {
        for (const entry of this.pendingDebounces.values())
            if (entry.timer) clearTimeout(entry.timer);
        this.pendingDebounces.clear();
        this.deferredQueue.clear();
    }
}

export function createArtifactConsumerGraph(opts = {}) {
    return new ArtifactConsumerGraph(opts);
}
