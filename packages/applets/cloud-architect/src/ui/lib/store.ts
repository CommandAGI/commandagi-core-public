"use client";
// The Cloud Architect store — files in, system out. The `.tf` files inside ONE project folder are the
// source of truth; every edit reparses into the CloudSystem (the deployable-system schema —
// resources, relations, environments) the diagram/tree/inspector project from, and each source file
// is persisted straight back into that folder in the user's Drive. The "plan" log is a structural
// preview, not a real `terraform plan`.
//
// A SECOND source can also populate the schema: pasting a Mermaid class diagram (UML import) produces
// a candidate CloudSystem, which is diffed against the current one and — on Apply — merged into
// `system` WITHIN THE SCHEMA. This never touches `.tf` or live infrastructure (v1 stops at the
// schema, on purpose); the working diagram simply reflects resources the files don't yet describe
// until the project is edited to match.
//
// Which folder is open is decided by the URL and by nothing else (`/app/cloud-architect/<node…>`,
// docs/product/APP_URLS.md A18), so {@link CloudState.open} takes the project root and is re-entrant:
// navigating to another project swaps the whole store, and renaming the open folder re-points the host
// in place without disturbing a single loaded buffer.

import { createContext, createElement, useContext, type ReactNode } from "react";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { type CloudSystem, emptySystem } from "@commandagi/app-cloud-architect/model";
import { parseProject } from "@commandagi/app-cloud-architect/hcl";
import { parseMermaidClassDiagram } from "@commandagi/app-cloud-architect/uml";
import { diffSystems, applyDiff, type SystemDiff } from "@commandagi/app-cloud-architect/diff";
import { SAMPLE_PROJECT } from "@commandagi/app-cloud-architect/sample";
import {
  WorkbenchCloudHost,
  relativePath,
  loadCloudProject,
  type CloudProjectHost,
  type CloudSurface,
} from "./host";
import { buildStructuralPlan, type PlanLine } from "@commandagi/app-cloud-architect/plan";

export type { PlanLine } from "@commandagi/app-cloud-architect/plan";

export type CloudSaveState = "idle" | "saving" | "saved" | "error";

/** The project folder `/app/cloud-architect/<node…>` addresses, resolved by the document shell. */
export interface CloudProjectRoot {
  /** The folder node's identity — the durable half of the URL. Project switches key off this. */
  id: string;
  /** The folder's own name. State, because the header renames it in place. */
  name: string;
  /** The folder's OWN full Drive path (`Projects/infra`) — what `?path=` lists. */
  dir: string;
}

export function cloudSaveLabel(
  state: CloudSaveState,
  labels: { saving: string; error: string; saved: string; idle: string },
): string {
  switch (state) {
    case "saving":
      return labels.saving;
    case "error":
      return labels.error;
    case "saved":
      return labels.saved;
    case "idle":
      return labels.idle;
  }
}

interface CloudState {
  /**
   * Loading a project has four genuinely different outcomes and each has a different next action, so
   * they are four states rather than one boolean with an empty file list standing in for failure — a
   * failed load that renders as "no Terraform files here" is indistinguishable from an empty folder.
   */
  status: "idle" | "loading" | "ready" | "failed";
  loadError: string | null;
  root: CloudProjectRoot | null;
  files: { path: string; text: string }[];
  activeFile: string;
  system: CloudSystem;
  /** The canonical `res:<kind>:<id>` key of the selected resource, or null. */
  selection: string | null;
  planLog: PlanLine[];
  saveState: CloudSaveState;
  saveError: string | null;
  dirtyFiles: string[];

  // UML import — a candidate system compared against `system`, applied within the schema only.
  importText: string;
  importCandidate: CloudSystem | null;
  importDiff: SystemDiff | null;

  open: (root: CloudProjectRoot) => Promise<void>;
  setActiveFile: (path: string) => void;
  setFileText: (path: string, text: string) => void;
  addFile: (path: string) => Promise<void>;
  seedSample: () => Promise<void>;
  persistFile: (path: string) => Promise<void>;
  persistAll: () => Promise<void>;
  select: (key: string | null) => void;
  runPlan: () => void;

  setImportText: (text: string) => void;
  previewImport: () => void;
  applyImport: () => void;
  clearImport: () => void;
}

const EMPTY_SYSTEM: CloudSystem = emptySystem();
const SAVE_DELAY_MS = 550;

export function createCloudStore(
  options: {
    host?: CloudProjectHost;
    saveDelayMs?: number;
    /** The pane's files (the workbench editor surface), read when a stack is opened over them. */
    surface?: () => CloudSurface;
  } = {},
) {
  // The host is injected by tests and constructed from the open project otherwise. It is never
  // "picked" between two implementations: the project is a folder of the workbench project, so the pane is the host.
  let host: CloudProjectHost | null = options.host ?? null;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const saveDelayMs = options.saveDelayMs ?? SAVE_DELAY_MS;
  // Guards a load against a faster navigation to another project landing behind it.
  let openToken = 0;

  const clearTimers = () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };

  const requireHost = (): CloudProjectHost => {
    if (!host) throw new Error("Cloud Architect has no open project");
    return host;
  };

  return create<CloudState>((set, get) => ({
    status: "idle",
    loadError: null,
    root: null,
    files: [],
    activeFile: "",
    system: EMPTY_SYSTEM,
    selection: null,
    planLog: [],
    saveState: "idle",
    saveError: null,
    dirtyFiles: [],
    importText: "",
    importCandidate: null,
    importDiff: null,

    open: async (root) => {
      const current = get().root;
      if (current && current.id === root.id) {
        // Same project, possibly a new address: the folder was renamed in place. Re-point the host so
        // open edits keep saving into it, and leave every loaded buffer exactly as it is.
        requireHost().root = root.dir;
        if (current.dir !== root.dir || current.name !== root.name) set({ root });
        return;
      }

      const token = ++openToken;
      clearTimers();
      const active = options.host ?? new WorkbenchCloudHost(root.dir, options.surface ?? null);
      active.root = root.dir;
      host = active;
      set({
        status: "loading",
        loadError: null,
        root,
        files: [],
        activeFile: "",
        system: EMPTY_SYSTEM,
        selection: null,
        planLog: [],
        saveState: "idle",
        saveError: null,
        dirtyFiles: [],
        importText: "",
        importCandidate: null,
        importDiff: null,
      });

      try {
        const files = await loadCloudProject(active);
        if (token !== openToken) return;
        set({
          status: "ready",
          files,
          activeFile: files[0]?.path ?? "",
          system: parseProject(files),
          saveState: files.length > 0 ? "saved" : "idle",
        });
      } catch (error) {
        if (token !== openToken) return;
        set({
          status: "failed",
          loadError: error instanceof Error ? error.message : "",
        });
      }
    },

    setActiveFile: (path) => set({ activeFile: path }),

    setFileText: (path, text) => {
      const files = get().files.map((file) => (file.path === path ? { ...file, text } : file));
      const dirtyFiles = get().dirtyFiles.includes(path)
        ? get().dirtyFiles
        : [...get().dirtyFiles, path];
      set({
        files,
        system: parseProject(files),
        planLog: [],
        dirtyFiles,
        saveState: "saving",
        saveError: null,
      });
      const existing = timers.get(path);
      if (existing) clearTimeout(existing);
      timers.set(
        path,
        setTimeout(() => {
          timers.delete(path);
          void get().persistFile(path);
        }, saveDelayMs),
      );
    },

    addFile: async (path) => {
      const clean = relativePath(path);
      if (!clean || get().files.some((file) => file.path === clean)) return;
      const file = { path: clean, text: `# ${clean}\n` };
      const files = [...get().files, file];
      set({
        files,
        activeFile: clean,
        system: parseProject(files),
        planLog: [],
        dirtyFiles: [...get().dirtyFiles, clean],
        saveState: "saving",
        saveError: null,
      });
      await get().persistFile(clean);
    },

    /**
     * Write the sample stack into the open project — the ONE way it is ever created. It used to be
     * seeded automatically whenever a folder looked empty, which wrote five files nobody asked for;
     * now it is a button on the empty canvas, and only reachable while the project really is empty.
     */
    seedSample: async () => {
      if (get().files.length > 0) {
        throw new Error("Cloud Architect only seeds the sample stack into an empty project");
      }
      const files = SAMPLE_PROJECT.map((file) => ({ ...file }));
      set({
        files,
        activeFile: files[0]?.path ?? "",
        system: parseProject(files),
        planLog: [],
        dirtyFiles: files.map((file) => file.path),
        saveState: "saving",
        saveError: null,
      });
      for (const file of files) await get().persistFile(file.path);
    },

    persistFile: async (path) => {
      const pendingTimer = timers.get(path);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        timers.delete(path);
      }
      const file = get().files.find((candidate) => candidate.path === path);
      if (!file) return;
      const bodyBeingSaved = file.text;
      set({ saveState: "saving", saveError: null });
      try {
        await requireHost().write(path, bodyBeingSaved);
        const current = get().files.find((candidate) => candidate.path === path);
        if (current?.text === bodyBeingSaved) {
          const dirtyFiles = get().dirtyFiles.filter((dirty) => dirty !== path);
          set({
            dirtyFiles,
            saveState: dirtyFiles.length === 0 ? "saved" : "saving",
            saveError: null,
          });
        }
      } catch (error) {
        set({
          saveState: "error",
          saveError: error instanceof Error ? error.message : "",
        });
      }
    },

    persistAll: async () => {
      clearTimers();
      await Promise.all(get().dirtyFiles.map((path) => get().persistFile(path)));
    },

    select: (key) => set({ selection: key }),

    runPlan: () => set({ planLog: buildStructuralPlan(get().system) }),

    setImportText: (text) => set({ importText: text, importCandidate: null, importDiff: null }),

    /** Parse the pasted Mermaid text and diff it against the current system. A failed import (a
     *  fatal, `error`-severity diagnostic) still previews — the diagnostics list is exactly how a
     *  failure is reported — but no diff is computed, since diffing a broken import is not
     *  defensible (diffSystems itself refuses). */
    previewImport: () => {
      const candidate = parseMermaidClassDiagram(get().importText);
      const fatal = candidate.diagnostics.some((d) => d.severity === "error");
      set({
        importCandidate: candidate,
        importDiff: fatal ? null : diffSystems(get().system, candidate),
      });
    },

    /**
     * UML import is ADDITIVE, on purpose: a diagram rarely redescribes an entire Terraform project
     * (nobody draws the subnets), so treating it as the whole next state would delete every resource
     * it simply didn't mention — the worst possible surprise from pasting a small fragment. `diffDiff`
     * stays an honest, faithful comparison (a "removed" resource IS reviewable in the diff, right
     * here, before Apply); this is the one deliberate product policy layered on top of it: nothing a
     * partial import didn't mention is ever pruned. A caller that genuinely wants full-state
     * replacement can call `applyDiff` directly — it is exported from the package unmodified.
     */
    applyImport: () => {
      const { importDiff, importCandidate } = get();
      if (!importDiff || !importCandidate) return;
      const applied = applyDiff(importDiff, importCandidate);
      const keptResources = importDiff.resources
        .filter((c) => c.kind === "removed")
        .map((c) => c.resource);
      const keptRelations = importDiff.relations
        .filter((c) => c.kind === "removed")
        .map((c) => c.relation);
      const merged: CloudSystem = {
        ...applied,
        resources: [...applied.resources, ...keptResources],
        relations: [...applied.relations, ...keptRelations],
      };
      set({
        system: merged,
        planLog: [],
        importText: "",
        importCandidate: null,
        importDiff: null,
      });
    },

    clearImport: () => set({ importText: "", importCandidate: null, importDiff: null }),
  }));
}

export type CloudStore = ReturnType<typeof createCloudStore>;

/**
 * One store per pane. The web app mounted one Cloud Architect per page, so a module-level store was one per stack; in
 * the workbench two panes can show two stacks side by side, so each pane makes its own ({@link CloudStoreProvider})
 * and every component reads the store of the pane it is in.
 */
const CloudStoreContext = createContext<CloudStore | null>(null);
const standalone = createCloudStore();
export function CloudStoreProvider({
  store,
  children,
}: {
  store: CloudStore;
  children?: ReactNode;
}) {
  return createElement(CloudStoreContext.Provider, { value: store }, children);
}
export function useCloudStore(): CloudStore {
  return useContext(CloudStoreContext) ?? standalone;
}
/** The pane's Cloud Architect state, by selector. */
export function useCloud<T>(selector: (s: CloudState) => T): T {
  return (useCloudStore() as UseBoundStore<StoreApi<CloudState>>)(selector);
}
