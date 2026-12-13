/** A run written through the platform's run door (run-door.js). */
export const RUN_COPY_MAX: number;
export interface RunDoor {
  sink: { write(rel: string, bytes: Uint8Array): Promise<{ version: null }>; append(rel: string, bytes: Uint8Array): Promise<{ size: number }> };
  flush(): Promise<void>;
  start(): void;
  close(): Promise<void>;
  copied(runId: string): boolean;
}
export function runDoor(options: { url: string; token: string; fetch?: (url: string, init?: RequestInit) => Response | Promise<Response>; everyMs?: number; log?: (...args: unknown[]) => void }): RunDoor;
