"use client";

import { isDirectory } from "@commandagi/node-kinds";
// Walks the project directory (through the host adapter) into a flat list + a nested tree, refreshed
// whenever the fs changes (store.fsVersion). Shared by the Files tree and every resource panel (Layers /
// Scenarios / Models / Data / Bookmarks) that filters the same listing by file type.

import { useEffect, useState } from "react";
import { useGeo, useGeoStore } from "../lib/store";
import type { FileEntry } from "../lib/host";

export interface TreeNode extends FileEntry {
  children?: TreeNode[];
}

/**
 * Walk the OPEN project's folder — the directory holding the `.geo.tsx` the route resolved. There is no
 * ambient project root any more, so with no document open there is nothing to list (the applet is
 * showing its loading or error surface in that window, never a tree of someone else's folder).
 */
export function useTree(rootDir?: string): {
  tree: TreeNode[];
  files: FileEntry[];
  reload: () => void;
} {
  const host = useGeo((s) => s.host);
  const project = useGeo((s) => s.project);
  const fsVersion = useGeo((s) => s.fsVersion);
  const geoStore = useGeoStore();
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const dir = rootDir ?? project?.root ?? null;

  useEffect(() => {
    let alive = true;
    if (dir === null) {
      setTree([]);
      setFiles([]);
      return;
    }
    const flat: FileEntry[] = [];
    const walk = async (at: string): Promise<TreeNode[]> => {
      const entries = await host.listDirectory(at);
      const nodes: TreeNode[] = [];
      for (const e of entries) {
        if (isDirectory(e.type)) nodes.push({ ...e, children: await walk(e.path) });
        else {
          flat.push(e);
          nodes.push(e);
        }
      }
      return nodes;
    };
    void walk(dir).then((t) => {
      if (!alive) return;
      setTree(t);
      setFiles(flat);
    });
    return () => {
      alive = false;
    };
  }, [host, dir, fsVersion]);

  return { tree, files, reload: () => geoStore.setState((s) => ({ fsVersion: s.fsVersion + 1 })) };
}
