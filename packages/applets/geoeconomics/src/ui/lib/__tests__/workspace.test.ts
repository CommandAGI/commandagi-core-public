// A geo project's view (camera, timeline, selection) is the studio's own state, written to the project's workspace
// file beside the manifest; the manifest's `defaultCamera` and `defaultDateRange` are the document's, and the studio
// never writes them. This is the other half of `codeManifest.test.ts` (the host's smallest write-back into a
// `.geo.tsx`): a pan or a zoom leaves the code as it is. The files are in memory (./mem-io).
import { describe, expect, it } from "vitest";
import { NEW_PROJECT_DATA } from "@commandagi/app-geoeconomics/newProject";
import { createGeoStore, type GeoProject } from "../store";
import { MemIO } from "./mem-io";

const MANIFEST = "geoeconomics/Trade war.geo.tsx";
const MANIFEST_BYTES = JSON.stringify(NEW_PROJECT_DATA);

describe("a geo project's view", () => {
  it("is written to the project's workspace file, never into its manifest's code", async () => {
    const host = new MemIO();
    host.files.set(MANIFEST, MANIFEST_BYTES);
    const store = createGeoStore();
    store.setState({
      host,
      ready: true,
      project: { nodeId: MANIFEST, name: "Trade war.geo.tsx", path: MANIFEST, root: "geoeconomics" } as unknown as GeoProject,
    });
    store.getState().setCamera({ scale: 480 });
    await store.getState().persistWorkspace();
    expect(host.files.get(MANIFEST)).toBe(MANIFEST_BYTES);
    const workspace = [...host.files.keys()].find((p) => p.endsWith(".workspace"));
    expect(workspace).toBe("geoeconomics/workspaces/Trade war.workspace");
    const saved = JSON.parse(host.files.get(workspace!)!);
    expect(saved.data.view.camera.scale).toBe(480);
  });
});
