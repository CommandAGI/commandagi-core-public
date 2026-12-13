// A geo project's layer and saved view are code (docs/formats.md § a geo project's documents and records): the store
// reads a layer as the envelope its code declares, and an edit of one field is one rewritten attribute; a saved view is
// a new `.geoview.tsx` that runs to the view on screen. Over the shipped demo's layer, in memory (./mem-io).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createGeoStore, type GeoProject } from "../store";
import type { GeoFile } from "@commandagi/app-geoeconomics/schemas";
import { MemIO } from "./mem-io";

const SHIPPED = readFileSync(new URL("../../../../../../../working/home+org-commandagi+Demos/Chokepoint severity/layers/energy/chokepoints.geolayer.tsx", import.meta.url), "utf8");
const LAYER = "gulf/layers/energy/chokepoints.geolayer.tsx";

function opened() {
  const host = new MemIO();
  host.files.set(LAYER, SHIPPED);
  const store = createGeoStore();
  store.setState({ host, ready: true, project: { nodeId: "gulf/Gulf.geo.tsx", name: "Gulf.geo.tsx", path: "gulf/Gulf.geo.tsx", root: "gulf" } as unknown as GeoProject });
  return { host, store };
}

describe("a geo project's layer in code", () => {
  it("reads as its envelope, and a changed opacity is the one attribute the store rewrites", async () => {
    const { host, store } = opened();
    const entry = await store.getState().loadFile(LAYER);
    if (!("ok" in entry) || !entry.ok) throw new Error(`not read: ${JSON.stringify(entry)}`);
    const file = entry.file as GeoFile<"layer">;
    expect(file.name).toBe("chokepoints");
    expect(file.data.opacity).toBe(1);
    const data = { ...file.data, opacity: 0.4 };
    // The store stamps updatedAt; the code holds no times, so only the opacity changes.
    await store.getState().writeFile(LAYER, { ...file, data });
    expect(host.files.get(LAYER)).toBe(SHIPPED.replace("opacity={1}", "opacity={0.4}"));
    expect((host.json(LAYER) as GeoFile<"layer">).data.opacity).toBe(0.4);
  });

  it("saves a view as a new .geoview.tsx that runs to the camera and layers on screen", async () => {
    const { host, store } = opened();
    store.setState({ enabledLayers: [LAYER] });
    store.getState().setCamera({ centerLng: 52, centerLat: 26, scale: 600 });
    const path = await store.getState().saveView("Gulf energy");
    expect(path).toBe("gulf/views/gulf-energy.geoview.tsx");
    expect(host.files.get(path)).toMatch(/^\/\/ gulf-energy: a geo view in code\.[^\n]*\nexport default \(\) => \(\n  <geoview\n/);
    const view = host.json(path) as GeoFile<"view">;
    expect(view.name).toBe("Gulf energy");
    expect(view.data.camera).toEqual({ centerLng: 52, centerLat: 26, scale: 600 });
    expect(view.data.enabledLayers).toEqual([LAYER]);
  });
});
