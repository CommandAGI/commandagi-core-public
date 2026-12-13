"use client";
// The FILE-BEHAVIOUR ROUTER — "opening a file does the right thing" (spec §6). One place maps a path to
// its type-specific action so the Files tree, the resource panels, and drag-drop all behave identically.

import { useGeo } from "../lib/store";
import {
  geoTypeForNodeType,
  type ScenarioData,
  type ViewData,
  type WorkspaceData,
} from "@commandagi/app-geoeconomics/schemas";

export async function openGeoPath(path: string): Promise<void> {
  const s = useGeo.getState();
  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const node = (await s.host.listDirectory(parent)).find((entry) => entry.path === path);
  if (!node) throw new Error(`Geoeconomics file does not exist: ${path}`);
  const key = geoTypeForNodeType(node.type);
  switch (key) {
    case "layer": {
      if (!s.enabledLayers.includes(path)) s.toggleLayer(path);
      s.select({ kind: "layer", id: path });
      s.setRhsTab("configure");
      return;
    }
    case "scenario": {
      await s.openScenario(path);
      // Preload the scenario's events so the timeline + editor have them.
      const entry = await s.loadFile(path);
      if ("ok" in entry && entry.ok) {
        const dir = path.slice(0, path.lastIndexOf("/"));
        for (const rel of (entry.file.data as ScenarioData).events) {
          const p = rel.startsWith(".") ? resolveRel(dir, rel) : rel;
          await s.loadFile(p);
        }
      }
      return;
    }
    case "view": {
      const entry = await s.loadFile(path);
      if ("ok" in entry && entry.ok) s.restoreView(entry.file.data as ViewData);
      return;
    }
    case "workspace": {
      const entry = await s.loadFile(path);
      if ("ok" in entry && entry.ok) {
        const d = entry.file.data as WorkspaceData;
        s.restoreView(d.view);
        s.setLhsTab(d.lhsTab);
        s.setRhsTab(d.rhsTab);
      }
      return;
    }
    case "simulation": {
      const entry = await s.loadFile(path);
      if ("ok" in entry && entry.ok) {
        s.select({ kind: "simulation", id: path });
        s.setRhsTab("scenario");
      }
      return;
    }
    case "report": {
      await s.loadFile(path);
      s.setOpenReport(path);
      return;
    }
    case "graph": {
      await s.loadFile(path);
      s.setOpenGraph(path);
      return;
    }
    default: {
      await s.loadFile(path);
      s.select({ kind: "file", id: path });
      s.setRhsTab("inspect");
    }
  }
}

function resolveRel(baseDir: string, rel: string): string {
  const parts = baseDir.split("/");
  for (const seg of rel.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}
