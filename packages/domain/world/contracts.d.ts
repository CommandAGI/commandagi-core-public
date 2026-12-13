/** Design contracts for integrations. Runtime modules are dependency-free JavaScript. */
export type Domain = 'mechanical' | 'ee' | 'bio' | 'shared';
export type Vector3 = [number, number, number];
export interface Device { id: string; name: string; model: string; domain: Domain; profile: string; support: 'manual' | 'uncommissioned'; }
export interface BomItem { id: string; domain: Domain; item: string; quantity: number; unit_usd: number | null; price_basis: string; url?: string; notes?: string; checked?: string; owned?: boolean; }
/** One unit placed in a world: a uid, the device definition it is, and where it stands (mm, radians about Z). */
export interface Unit { uid: string; name: string; device: string; size_mm?: Vector3; domain?: Domain; support?: 'manual' | 'uncommissioned'; profile?: string; manualUrl?: string; position: Vector3; rotation: number; }
export interface Space { origin_mm: Vector3; size_mm: Vector3; }
/** worlds/<id>/world.tsx: where devices exist and act. Physical = real hardware; simulation = the simulator only. */
export interface World { id: string; name: string; from?: string; /** the `.3d.tsx` modelling this world, by path relative to its folder */ model?: string; description?: string; space?: Space; units: Unit[]; }
export interface FileEntry { id: string; path: string; name: string; kind: 'file' | 'directory'; mimeType?: string; size?: number; }
export interface OpenFile { name: string; path?: string; bytes: ArrayBuffer; mime?: string; }
export interface FileGraphPageQuery { mode?: 'browse' | 'search' | 'focus' | 'records'; q?: string; node?: string; types?: string[]; limit?: number; after?: string; sourceIndex?: number }
export interface FileGraphPage { nodes: import('./graphs.js').GraphNode[]; edges: import('./graphs.js').GraphEdge[]; total: number; truncated: boolean; next: string | null; complete: boolean }
export interface FileSource { id: string; name: string; list(path?: string): Promise<FileEntry[]>; read(path: string, entry?: FileEntry): Promise<OpenFile>; /** present only when the source can write; call only from an explicit user action */ write?(path: string, bytes: ArrayBuffer | Uint8Array): Promise<void>; /** Indexed entities through the same current source authority. */ graphPage?(path: string, query?: FileGraphPageQuery, options?: { signal?: AbortSignal }): Promise<FileGraphPage>; }
export interface Viewer { render(container: HTMLElement, file: OpenFile): Promise<() => void>; }
export interface RunOptions { signal?: AbortSignal; onProgress?: (fraction: number) => void; confirmed?: boolean; deviceId?: string; confirmedDeviceId?: string; }
export interface DeviceAdapter { run(program: string, options?: RunOptions): Promise<{status:string;note?:string}>; }
export interface RecipeStep { id: string; name: string; kind: 'software' | 'equipment' | 'review' | 'external'; }
export interface Evidence { kind: 'software' | 'physical' | 'simulation'; note: string; }
export type RecipeHandler = (context: {step: RecipeStep; signal?: AbortSignal}) => Promise<Evidence>;
