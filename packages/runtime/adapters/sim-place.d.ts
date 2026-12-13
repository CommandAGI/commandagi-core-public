/** The server place a session moves to (sim-place.js). */
import type { SimPort } from "./sim-session.js";
export function simTicketDoor(name: string): string;
export function serverPlace(options: { scene: unknown | (() => unknown); devices?: () => Promise<Record<string, unknown>>; name?: string; door?: (name: string) => string; fetchImpl?: typeof fetch; headers?: Record<string, string>; connect?: (url: string) => WebSocket }): { kind: string; why: string | null; port(): Promise<SimPort> };
