/** Types for computer.mjs: the computer driver (the subset TypeScript callers use). */
export type Exec = (file: string, args: string[], options: Record<string, unknown>) => Promise<{ stdout: string | Buffer; stderr: string }>;
export function runFile(file: string, args: string[], options?: { signal?: AbortSignal; timeout?: number; binary?: boolean; env?: Record<string, string | undefined>; input?: string; quiet?: boolean }): Promise<{ stdout: string | Buffer; stderr: string }>;
export function which(name: string, env?: Record<string, string | undefined>, platform?: string): Promise<string | null>;
export const CAPTURE_TIMEOUT_MS: number;
export const HUNG_PAUSE: Readonly<{ firstMs: number; capMs: number }>;
export const SETTLE: Readonly<{ probeMs: number; reactionMs: number; quietMs: number; capMs: number }>;
export interface Rect { x: number; y: number; width: number; height: number }
export interface FrameMeta { id: string; width: number; height: number; region: Rect; captured: { width: number; height: number }; at: string }
export interface DriverOptions {
  exec?: Exec;
  find?: (name: string, env?: Record<string, string | undefined>, platform?: string) => Promise<string | null>;
  env?: Record<string, string | undefined>;
  platform?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  idleMs?: number;
  settle?: { probeMs: number; reactionMs: number; quietMs: number; capMs: number };
  hungPause?: { firstMs: number; capMs: number };
  /** Rects (input units) painted out of every capture: an application's own windows. */
  masks?: () => Rect[];
  /** The programs that read the accessibility tree on macOS and Windows (atspi.py's JSON contract). */
  readers?: { darwin?: string; win32?: string };
  installHints?: Record<string, string>;
  paste?: boolean;
  pointer?: { park?: boolean; hider?: { hide?(): unknown; show?(): unknown; close?(): unknown } | null; fallback?: (() => Promise<{ x: number; y: number } | null>) | null } | null;
  focusGuard?: boolean;
  skipApps?: string[];
  treeMax?: number | null;
  typeDelayMs?: number | null;
}
export function createComputer(options?: DriverOptions): unknown;
export interface ActResult { status: string; changed?: boolean | null; region?: Rect | null; settle?: { reacted: boolean; ms: number; timedOut: boolean } | null; frame?: FrameMeta | null; parked?: { x: number; y: number }; displaced?: boolean; [k: string]: unknown }
export interface Elements { available: boolean; reason?: string; elements: Array<Record<string, unknown>>; focus?: string | null; truncated?: boolean; text: string }
/** This computer's desktop for an application that drives it with the person at it. */
export interface Desktop {
  readonly problems: { input: string | null; capture: string | null; tree: string | null };
  readonly armed: boolean;
  readonly busy: boolean;
  readonly frame: FrameMeta | null;
  readonly pointer: { x: number; y: number } | null;
  realPointer(): Promise<{ x: number; y: number } | null>;
  arm(why?: string): void;
  disarm(why?: string): void;
  screenshot(): Promise<{ frame: FrameMeta; image: { width: number; height: number; data: Uint8Array }; png(): string; jpeg(quality?: number): string; rule: string }>;
  elements(options?: { skipApps?: string[] }): Promise<Elements>;
  focusedWindow(): Promise<{ id: string; title: string; class: string; application?: boolean } | null>;
  toScreen(x: number, y: number): [number, number] | null;
  toFrame(x: number, y: number): [number, number] | null;
  act(record: Record<string, unknown>): Promise<ActResult>;
  stop(why?: string): Promise<{ stopped: true; released?: unknown }>;
  close(): Promise<void>;
}
export function openComputer(options?: DriverOptions & {
  monitor?: "primary" | "all" | number;
  maxEdge?: number;
  requireDisplay?: string | null;
  parkPointer?: boolean;
  cursorHider?: { hide?(): unknown; show?(): unknown; close?(): unknown } | null;
  pointerFallback?: (() => Promise<{ x: number; y: number } | null>) | null;
  onNote?: (text: string) => void;
}): Promise<Desktop>;
