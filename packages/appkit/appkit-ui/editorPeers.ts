/**
 * The other people in this pane's file and what each selected (docs/sync.md § multiplayer), as an editor's input. The
 * host gives each mounted editor its own source (a pane's file is not another pane's), so this is a context and not a
 * module-level channel like `editorDeixis`. A selection is what that person's deixis picker named at their last click:
 * the same `{ node, path, label, kind }` an editor's picker returns, so an editor finds it in its own model by the
 * handles it gave.
 *
 * An editor outside a live file (a local folder, a preview, a test) reads `[]`.
 */
import { createContext, useContext, useSyncExternalStore } from "react";
import type { InteractionTarget } from "./editorDeixis";

/** One other person's selection: who, their colour (a hue 0..359, the same at every page) and the targets. */
export interface PeerSelection {
  session: string;
  user: string;
  name: string;
  hue: number;
  selection: InteractionTarget[];
}

export interface EditorPeersSource {
  get(): readonly PeerSelection[];
  subscribe(cb: () => void): () => void;
}

const NONE: readonly PeerSelection[] = [];
const empty: EditorPeersSource = { get: () => NONE, subscribe: () => () => {} };

export const EditorPeersScope = createContext<EditorPeersSource | null>(null);

/** The others' selections in this pane's file, current. */
export function usePeerSelections(): readonly PeerSelection[] {
  const source = useContext(EditorPeersScope) ?? empty;
  return useSyncExternalStore(source.subscribe, source.get, source.get);
}

/** A peer's colour as CSS, the lightness the shell's presence layer uses for its pointers. */
export const peerColor = (hue: number, alpha = 1) => `hsl(${hue} 75% 55%${alpha < 1 ? ` / ${alpha}` : ""})`;
