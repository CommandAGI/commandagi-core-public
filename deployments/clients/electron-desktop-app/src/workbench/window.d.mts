// Types for window.mjs (plain JS so tests/workbench/desktop.test.mjs drives it with plain Node).
export interface KeptWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  isVisible(): boolean;
  show(): void;
  focus(): void;
  once(event: "closed", fn: () => void): unknown;
}
export interface WindowKeeper<W extends KeptWindow> {
  /** The open window, or null (never a destroyed one). */
  current(): W | null;
  /** Open a window (the one already opening, if any). */
  open(): Promise<W | null>;
  /** Bring the window forward, opening a new one if the last was closed. */
  show(): Promise<W | null>;
}
export declare function windowKeeper<W extends KeptWindow>(o: {
  create: () => W;
  load: (w: W) => Promise<void>;
  canOpen?: () => boolean;
}): WindowKeeper<W>;
