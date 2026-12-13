/** Types for computaco.js: CommandAGI's computer channel on computaco's simulations (docs/providers/computaco.md). */
export const COMPUTACO_URL: string;
export const COMPUTACO_TEMPLATE: string;
export const IDLE_TTL_S: number;
export const PLATFORMS: Readonly<Record<"macos" | "windows" | "ubuntu" | "ios" | "android", { width: number; height: number }>>;

export interface ComputacoCall {
  (method: string, path: string, body?: unknown, options?: { bearer?: string }): Promise<any>;
  raw(method: string, path: string, options?: { bearer?: string }): Promise<{ bytes: Uint8Array; headers: Headers }>;
}
export function computacoCall(options: { url?: string | null; key: string; fetchImpl?: typeof fetch; timeoutMs?: number }): ComputacoCall;
export function capacityOf(call: ComputacoCall): Promise<number | null>;
export function engineKey(combo: string): string;
export function stepsOf(action: Record<string, any>, at: { width: number; height: number; center: (id: string) => [number, number] }): Array<{ family: string; op: string; payload: Record<string, unknown> }>;
export function elementsOfScene(scene: any): { elements: ComputacoElement[]; text: string; stacking: string[]; source: "scene" };

export interface ComputacoElement {
  id: string;
  role: string;
  name: string;
  value?: string;
  actions: string[];
  rect: { x: number; y: number; width: number; height: number };
  target: string;
  focused?: true;
  disabled?: true;
}
export interface ComputacoFrame { id: string; width: number; height: number; png: string; state: string }
export interface SavedComputer {
  id: string;
  template: string;
  platform: string;
  agent: string;
  token: string;
  machine: string;
  user: string | null;
  state: string;
  engine: string | null;
  build: string | null;
}
export interface ComputacoComputer {
  id: string;
  template: string;
  machine: string;
  user: string | null;
  platform: string;
  width: number;
  height: number;
  agent: string;
  engine: string | null;
  build: string | null;
  saved(): SavedComputer;
  act(action: Record<string, any>, options?: { frame?: boolean }): Promise<{ changed: boolean; effect: string[]; state: string; frame?: ComputacoFrame }>;
  elements(): Promise<{ elements: ComputacoElement[]; text: string; stacking: string[]; source: "scene" }>;
  frame(): Promise<ComputacoFrame>;
  launch(kind: string, argument?: string): Promise<{ value: unknown }>;
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, content: string | { bytes: Uint8Array }): Promise<any>;
  touch(): Promise<any>;
  stateHash(): string;
  close(): Promise<{ closed: true }>;
}
export function openComputer(call: ComputacoCall, options?: { platform?: string; template?: string; seed?: number; idleTtl?: number; name?: string }): Promise<ComputacoComputer>;
export function attachComputer(call: ComputacoCall, saved: SavedComputer): ComputacoComputer;
