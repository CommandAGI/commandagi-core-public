/**
 * Local-host unified save -> manifest -> reverse dependency graph -> consumer/thumbnail trigger coordinator.
 *
 * Wraps `ArtifactConsumerGraph` for the local host so saving any file (plain `.tsx`/`.ts`/`.py`/`.rs`,
 * compound `.3d.tsx`/`.vid.tsx`, or ordinary `.png`/`.csv`/`.md`) updates its ModuleManifest,
 * invalidates reverse dependents of its default and named exports, and triggers thumbnail/consumer updates.
 */
import { ArtifactConsumerGraph, normalizeArtifactPath } from '../../domain/world/artifact-consumers.js';
import { isCodeFilePath } from '../../domain/world/value-kinds.js';

/**
 * Create a local-host artifact trigger coordinator.
 */
export function createHostArtifactTriggers({
    debounceMs = 250,
    onThumbnailInvalidate = null,
    onDependentInvalidate = null,
    onSurfaceNotify = null,
} = {}) {
    const graph = new ArtifactConsumerGraph({
        debounceMs,
        onThumbnail: event => onThumbnailInvalidate?.(event),
        onDependentInvalidated: event => onDependentInvalidate?.(event),
        onSurfaceNotify: event => onSurfaceNotify?.(event),
    });

    return {
        graph,
        indexFile(input) {
            return graph.indexFile(input);
        },
        onFileSaved({ path, source, bytes, mime = '', evalGraph = null, reason = 'interactive', updatedAt = Date.now(), size = null, changedExports = null }) {
            let text = source;
            if (text === undefined && bytes && isCodeFilePath(path)) {
                try {
                    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
                    text = new TextDecoder('utf-8', { fatal: false }).decode(view);
                } catch {
                    text = undefined;
                }
            }
            const byteLength = size ?? (bytes ? (bytes.byteLength ?? bytes.length ?? null) : (typeof text === 'string' ? Buffer.byteLength(text, 'utf8') : null));
            return graph.onFileSaved({
                path: normalizeArtifactPath(path),
                source: text,
                bytes,
                mime,
                evalGraph,
                reason,
                updatedAt,
                size: byteLength,
                changedExports,
            });
        },
        onFileRemoved(path) {
            return graph.removeFile(path);
        },
        getManifest(path) {
            return graph.getManifest(path);
        },
        dependentsOf(path, opts) {
            return graph.dependentsOf(path, opts);
        },
        dependenciesOf(path, opts) {
            return graph.dependenciesOf(path, opts);
        },
        registerConsumer(registration) {
            return graph.registerConsumer(registration);
        },
        subscribeSurface(pathOrWildcard, listener) {
            return graph.subscribeSurface(pathOrWildcard, listener);
        },
        flushDebounced() {
            return graph.flushDebounced();
        },
        runDeferred(path = null) {
            return graph.runDeferred(path);
        },
        dispose() {
            graph.dispose();
        },
    };
}

/** Shared default host trigger instance; host write doors notify it best-effort. */
export const hostArtifactTriggers = createHostArtifactTriggers();
