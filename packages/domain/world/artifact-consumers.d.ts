/** Unified Save -> Manifest -> Reverse Dependency Graph -> Consumer/Thumbnail Trigger Engine. */
import type { ModuleManifest } from "./value-kinds.js";

export type ConsumerPolicy = "eager" | "debounced" | "on-demand";
export type SaveReason = "interactive" | "batch" | "stream-append";

export interface ArtifactSaveEvent {
  readonly path: string;
  readonly reason: SaveReason;
  readonly manifest: ModuleManifest;
  readonly previousManifest: ModuleManifest | null;
  readonly invalidatedPaths: readonly string[];
  readonly thumbnailPaths: readonly string[];
  readonly at: number;
}

export interface ConsumerRegistration {
  id: string;
  acceptsKinds?: readonly string[];
  acceptsAll?: boolean;
  policy?: ConsumerPolicy;
  debounceMs?: number;
  resolvePolicy?: ((event: ArtifactSaveEvent) => ConsumerPolicy | null) | null;
  run: (event: ArtifactSaveEvent) => void;
}

export interface TriggeredConsumerRecord {
  id: string;
  policy: "eager" | "debounced";
  executed?: boolean;
  scheduled?: boolean;
  debounceMs?: number;
  paths: readonly string[];
}

export interface DeferredConsumerRecord {
  id: string;
  policy: "on-demand";
  reason: SaveReason;
  paths: readonly string[];
}

export interface SaveTriggerResult {
  manifest: ModuleManifest;
  invalidatedPaths: string[];
  triggeredConsumers: TriggeredConsumerRecord[];
  deferredConsumers: DeferredConsumerRecord[];
}

export interface IndexFileInput {
  path: string;
  source?: string;
  bytes?: ArrayBuffer | Uint8Array;
  mime?: string;
  evalGraph?: Record<string, unknown> | null;
  updatedAt?: number | null;
  size?: number | null;
}

export interface OnFileSavedInput extends IndexFileInput {
  reason?: SaveReason;
  changedExports?: readonly string[] | null;
}

export interface ArtifactConsumerGraphOptions {
  includeBuiltins?: boolean;
  debounceMs?: number;
  onThumbnail?: ((event: ArtifactSaveEvent) => void) | null;
  onDependentInvalidated?: ((event: ArtifactSaveEvent) => void) | null;
  onSurfaceNotify?: ((event: ArtifactSaveEvent) => void) | null;
}

export declare function normalizeArtifactPath(filePath: string): string;
export declare function thumbnailPolicyFor(manifest: ModuleManifest | null | undefined, reason?: SaveReason): ConsumerPolicy | null;

export declare class ArtifactConsumerGraph {
  readonly manifests: Map<string, ModuleManifest>;
  readonly forwardDeps: Map<string, Set<string>>;
  readonly reverseDeps: Map<string, Set<string>>;
  readonly reverseExportDeps: Map<string, Set<string>>;
  constructor(opts?: ArtifactConsumerGraphOptions);
  subscribeSurface(pathOrWildcard: string, listener: (event: ArtifactSaveEvent) => void): () => void;
  registerConsumer(registration: ConsumerRegistration): string;
  unregisterConsumer(id: string): void;
  indexFile(input: IndexFileInput): ModuleManifest;
  removeFile(path: string): string[];
  getManifest(path: string): ModuleManifest | null;
  dependenciesOf(path: string, opts?: { transitive?: boolean }): string[];
  dependentsOf(path: string, opts?: { exportName?: string | null; changedExports?: readonly string[] | null; transitive?: boolean }): string[];
  onFileSaved(input: OnFileSavedInput): SaveTriggerResult;
  flushDebounced(): { id: string; path: string }[];
  runDeferred(path?: string | null): { id: string; path: string }[];
  dispose(): void;
}

export declare function createArtifactConsumerGraph(opts?: ArtifactConsumerGraphOptions): ArtifactConsumerGraph;
