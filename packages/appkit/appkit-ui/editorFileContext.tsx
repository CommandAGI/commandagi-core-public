"use client";
// The open file's identity, shared from {@link ./EditorHost} down to whatever {@link ./FocusFrame} an
// editor renders — so FocusFrame can mount the Agents sidebar (the Agents sidebar (`deployments/platform/cloudflare/web-app-worker/src/components/AgentSidebar.tsx`)) as a
// universal RightDock tab WITHOUT every editor having to thread the file id through. EditorHost wraps
// the editor surface in this provider; FocusFrame reads it (an explicit `agentFile` prop still wins,
// for editors mounted outside EditorHost). Absent (null) → no Agents tab (e.g. a focused stream).
import { createContext, useContext, type ReactNode } from "react";
import type { NodeType } from "@commandagi/node-kinds";

export interface EditorFile {
  fileId: string;
  fileName: string;
  fileType: NodeType;
  /** The project the file belongs to (so a spun-up agent thread lands in it). Personal → undefined. */
  ownerScope?: string;
}

const EditorFileContext = createContext<EditorFile | null>(null);

export function EditorFileProvider({
  value,
  children,
}: {
  value: EditorFile | null;
  children: ReactNode;
}) {
  return <EditorFileContext.Provider value={value}>{children}</EditorFileContext.Provider>;
}

export function useEditorFile(): EditorFile | null {
  return useContext(EditorFileContext);
}
