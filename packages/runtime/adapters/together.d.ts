/** A page's presence in the Matrix (docs/matrix/together.md). */
import type { Visibility, WalkerFrame } from "../../domain/world/together.js";

export interface TogetherPeer {
  handle: string;
  name: string;
  frame: WalkerFrame;
  at: number;
  via: string;
}
export interface TogetherLine {
  kind: "say" | "emote";
  handle: string;
  name: string;
  text: string | null;
  emote: string | null;
  at: number;
  where: "session" | "place";
  mine: boolean;
}
export interface TogetherState {
  me: string | null;
  visible: Visibility;
  session: string | null;
  following: string | null;
  refused: { what: string; why: string; at: number } | null;
  peers: TogetherPeer[];
  lines: TogetherLine[];
  followers: { handle: string; name: string }[];
}
export interface TogetherClient {
  move(frame: unknown): void;
  look(lat: number, lon: number): void;
  setVisible(v: Visibility): void;
  say(text: string, where?: "session" | "place"): boolean;
  emote(name: string): boolean;
  invite(): Promise<string>;
  join(code: string): boolean;
  leave(): void;
  follow(handle: string | null): void;
  block(handle: string): Promise<unknown>;
  report(handle: string, reason: string, note?: string): Promise<unknown>;
  blocked(): string[];
  state(): TogetherState;
  subscribe(fn: (s: TogetherState) => void): () => void;
  close(): void;
}
export function together(opts: {
  url(room: string, query: string): string;
  post(path: string, body: unknown): Promise<any>;
  WebSocket?: typeof WebSocket;
  now?: () => number;
}): TogetherClient;
