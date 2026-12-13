/** Types for linked-selection.js (docs/regions.md § linked selection): one tab's channel of picked and pointed-at parts. */
export interface LinkedState {
  selected: { from: string | null; keys: readonly string[] };
  hovered: { from: string | null; keys: readonly string[] } | null;
}
export interface LinkedChannel {
  get(): LinkedState;
  select(from: string, keys: readonly string[]): void;
  hover(from: string, keys: readonly string[] | null): void;
  subscribe(fn: (state: LinkedState) => void): () => void;
}
export function createLinkedSelection(): { channel(scope: string): LinkedChannel; drop(scope: string): void };
