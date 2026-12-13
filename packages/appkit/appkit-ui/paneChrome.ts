"use client";
import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * What the pane around an editor offers it, beyond FocusFrame's props: the place beside the file name in the pane's
 * title (the source affordance, `</>`, sits there) and the shell's command palette (Ctrl+Shift+P), which lists the
 * focused pane's commands. The workbench host (workbench/react/host.jsx) provides it per mounted surface; outside a
 * pane it is null and the kit keeps everything inside the editor.
 */
export interface PaneCommand {
  id: string;
  label: string;
  group?: string;
  /** As the kit writes it: "Mod+Shift+Z", "B", "[". */
  shortcut?: string;
  run: () => void;
}

/** Why the open file cannot be written here, in plain words, and the ways forward (a copy to the person's Drive). */
export interface ReadOnly {
  reason: string;
  actions: { id: string; label: string; run: () => void }[];
}

export interface PaneChrome {
  /** The element beside the file name in the pane's title row. */
  title: HTMLElement | null;
  /**
   * Whether the open file can be written here: `get()` is null while it can (or the shell does not know yet), and
   * `follow` tells when the answer changes (the platform answered what the person may do in another account's home).
   */
  readOnly?: { get(): ReadOnly | null; follow(onChange: () => void): () => void } | null;
  /** Replace the commands one owner (a `useCommands` call) gives the shell's palette. */
  setCommands(owner: string, list: PaneCommand[]): void;
}

export const PaneChromeContext = createContext<PaneChrome | null>(null);
export const usePaneChrome = (): PaneChrome | null => useContext(PaneChromeContext);

const NO_FOLLOW = () => () => {};
/** The open file's read-only note (`PaneChrome.readOnly`), followed: null while it can be written or outside a pane. */
export function useReadOnly(): ReadOnly | null {
  const ro = usePaneChrome()?.readOnly ?? null;
  // The reason is the snapshot (a string is stable between changes); the note is read with it.
  const snapshot = () => ro?.get()?.reason ?? null;
  const reason = useSyncExternalStore(ro?.follow ?? NO_FOLLOW, snapshot, snapshot);
  return reason === null ? null : (ro?.get() ?? null);
}
