/** The host of a simulation session (sim-host.js). */
export const STILL: number;
export const SETTLED_S: number;
export const LAYOUT_VERBS: string[];
export const CLOCK_VERBS: string[];
export function restKey(build: string, scene: unknown): Promise<string>;
export interface SimHostState { steps: number; asleep: boolean; settling: boolean; looking: boolean; t: number; epoch: number; scheduled: boolean; motion: number }
export interface SimHostOptions { importModule?: (url: string) => Promise<unknown> }
export interface SimHost { receive(message: unknown): void; state(): SimHostState }
export function createSimHost(options: SimHostOptions & { post(message: unknown, transfer?: Transferable[]): void }): SimHost;
export interface SimHostPort { onmessage: ((e: { data: any }) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void; terminate(): void; host: SimHost }
export function hostPort(options?: SimHostOptions): SimHostPort;
