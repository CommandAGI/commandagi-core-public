/** The kernel contract's one caller (docs/local-platform.md § kernels): types for kernels.js. */
export type KernelName = "3d" | "fea" | "slicer" | "flow";
/** `page`: the workbench page's own kernel (observe only); `local`: this computer's service; `cloud`: the platform. */
export type KernelPlace = "page" | "local" | "cloud";
export declare const KERNEL_NAMES: readonly KernelName[];
export declare const KERNEL_PLACES: readonly KernelPlace[];
export declare const validPlaces: (v: unknown) => boolean;
export declare function kernelPlaces(name: string, value: unknown): KernelPlace[];
export interface KernelInput {
  id: string;
  bytes?: string;
}
export declare function kernelFile(file: string | Uint8Array): Promise<Required<KernelInput>>;
export interface KernelRan {
  kernel: string;
  build: string | null;
  place: KernelPlace;
}
export interface KernelRequest {
  inputs: Record<string, KernelInput>;
  params: Record<string, unknown>;
}
export type KernelTransport = (path: string, request: KernelRequest | null) => Promise<{ status: number; body: unknown }>;
export declare function callKernel(call: {
  kernel: KernelName;
  op: string;
  files?: Record<string, string | Uint8Array>;
  params?: Record<string, unknown>;
  places: readonly KernelPlace[];
  at: Partial<Record<KernelPlace, KernelTransport | null>>;
}): Promise<{ status: number; body: Record<string, any> & { ran?: KernelRan } }>;
