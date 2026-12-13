/** Types for computer-use.js: the computer-use vocabulary (docs/computer-use.md). Only what TypeScript callers use. */
export interface ComputerFrame { width: number; height: number }
export interface ComputerAction { verb: string; [field: string]: unknown }
export interface ComputerControlSpec {
  channelId: "computer";
  kind: "computer";
  label: string;
  actions: string[];
  payloadSchema: Record<string, unknown>;
}
export const VERBS: readonly string[];
export const PLATFORM_VERBS: readonly string[];
/** Check one action and return it in canonical form; throws a refusal naming why. */
export function validateAction(record: Record<string, unknown>, options?: { frame?: ComputerFrame | null; verbs?: readonly string[] }): ComputerAction;
/** The control channel a computer declares on the platform wire: `computer`, its verbs bounded by the frame. */
export function computerControlSpecs(frame?: ComputerFrame | null): ComputerControlSpec[];
export function coordinateRule(frame?: ComputerFrame | null): string;
export interface Command { file: string; args: string[]; input?: string; quiet?: boolean }
export interface Backend { platform?: string; tool: string | null; session?: string; reason?: string; helper?: string; typeDelayMs?: number }
export const INSTALL_HINT: Readonly<Record<string, string>>;
export function parseCombo(combo: string): { mods: string[]; key: string };
export function inputBackend(platform: string, env?: Record<string, string | undefined>): Backend;
export function commandsFor(backend: Backend, action: ComputerAction): Command[];
export function accessibilityBackend(platform: string, options?: { readers?: { darwin?: string; win32?: string } }): Backend;
export function accessibilityArgs(backend: Backend, helperPath: string, op: Record<string, unknown>): string[];
export const PASTE_CHARS: number;
export function pastes(text: string): boolean;
export function pasteCommands(backend: Backend, text: string): { get: Command; set: Command; paste: Command } | null;
export function pointerQueryCommand(backend: Backend): (Command & { parse(stdout: string): { x: number; y: number } | null }) | null;
export function pointerMoveCommand(backend: Backend, x: number, y: number): Command | null;
