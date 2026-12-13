/** Types for computer-host.mjs: what the host lends of this computer (the subset TypeScript callers use). */
import type { ComputerLink } from '../../../deployments/clients/computer-host-daemon/src/computer.js';
export interface ComputerHost {
  platformLink(): ComputerLink & { close(): Promise<void>; records(): Record<string, unknown>[] };
  close(): void;
}
export function createComputerHost(options?: { env?: Record<string, string | undefined>; platform?: string; driver?: unknown; log?: (line: string) => void }): ComputerHost;
