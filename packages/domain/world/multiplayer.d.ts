/** Multiplayer (docs/sync.md § multiplayer): the merge of two saves, the presence frame, a person's colour. */
export interface Hunk {
  start: number;
  end: number;
  lines: string[];
}
export function lineHunks(a: string[], b: string[]): Hunk[];
export function mergeEdits(base: string, mine: string, theirs: string): { clean: true; text: string } | { clean: false; at: number };
export interface PresenceTarget {
  label?: string;
  node?: string;
  path?: string;
  kind?: string;
}
export interface PresenceState {
  pane?: string;
  cursor?: { x: number; y: number };
  selection?: PresenceTarget[];
}
export function presenceState(raw: unknown): PresenceState | null;
export function peerHue(id: unknown): number;
export interface PeerSelection {
  session: string;
  user: string;
  name: string;
  hue: number;
  selection: PresenceTarget[];
}
export function peerSelections(peers: unknown, me?: string | null): PeerSelection[];
