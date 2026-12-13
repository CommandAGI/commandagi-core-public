// A geo project whose manifest is code (`<name>.geo.tsx`): the studio's host reads it as the manifest's JSON and writes a
// change back into the code. Over the shipped example (working/home+user-commandagi+examples/ontology/Chokepoints.geo.tsx) and the pane's own
// contract (its source and its save), with the in-process runner standing in for the sandbox's worker.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runCodeSource } from "@commandagi/document/code/runner";
import { makeGeoProjectCode, NEW_PROJECT_DATA, parseGeoProject } from "../newProject";
import { WorkbenchGeoHost, type GeoSurface } from "../ui/lib/host";

const EXAMPLE = readFileSync(new URL("../../../../../working/home+user-commandagi+examples/ontology/Chokepoints.geo.tsx", import.meta.url), "utf8");

function pane(text: string) {
  const saved: string[] = [];
  let now = text;
  const surface = {
    source: { read: async () => new TextEncoder().encode(now) },
    onSave: async (body: string) => {
      saved.push(body);
      now = body;
    },
  } as unknown as GeoSurface;
  const host = new WorkbenchGeoHost(() => surface, "Chokepoints.geo.tsx", "", async (input) => runCodeSource(input));
  return { host, saved, text: () => now };
}

describe("a geo project's manifest in code", () => {
  it("reads as the manifest the studio parses, and a changed camera is one rewritten literal", async () => {
    const { host, saved, text } = pane(EXAMPLE);
    const body = await host.readFile("Chokepoints.geo.tsx");
    const parsed = parseGeoProject(body!);
    expect(parsed.ok && parsed.data.defaultCamera).toEqual({ centerLng: 40, centerLat: 25, scale: 320 });
    const manifest = JSON.parse(body!);
    manifest.data.defaultCamera.scale = 480;
    await host.writeFile("Chokepoints.geo.tsx", JSON.stringify(manifest));
    expect(saved).toEqual([EXAMPLE.replace("scale={320}", "scale={480}")]);
    expect(JSON.parse((await host.readFile("Chokepoints.geo.tsx"))!).data.defaultCamera.scale).toBe(480);
    expect(text()).toBe(saved[0]);
  });

  it("reads the files its code imports, from the manifest's own folder, and an import stays in the project", async () => {
    const files: Record<string, string> = { "studies/camera.ts": "export const SCALE = 640;\n", "shared/center.ts": "export const LNG = 12;\n" };
    const importing = EXAMPLE.replace("scale={320}", "scale={SCALE}").replace("centerLng={40}", "centerLng={LNG}");
    const code = `import { SCALE } from "./camera.ts";\nimport { LNG } from "../shared/center.ts";\n${importing}`;
    const asked: string[] = [];
    const surface = {
      source: { read: async () => new TextEncoder().encode(code) },
      readFileById: async (path: string) => {
        asked.push(path);
        return path in files ? new TextEncoder().encode(files[path]) : null;
      },
    } as unknown as GeoSurface;
    const open = (text: string) => {
      surface.source.read = async () => new TextEncoder().encode(text);
      return new WorkbenchGeoHost(() => surface, "studies/Chokepoints.geo.tsx", "studies", async (input) => runCodeSource(input)).readFile("studies/Chokepoints.geo.tsx");
    };
    const parsed = parseGeoProject((await open(code))!);
    expect(parsed.ok && parsed.data.defaultCamera).toEqual({ centerLng: 12, centerLat: 25, scale: 640 });
    expect(asked.sort()).toEqual(["shared/center.ts", "studies/camera.ts"]);
    await expect(open(`import { LNG } from "../../outside.ts";\n${EXAMPLE.replace("centerLng={40}", "centerLng={LNG}")}`)).rejects.toThrow(/outside\.ts/);
    expect(asked).not.toContain("../outside.ts");
  });

  it("refuses to write over a value the code computes", async () => {
    const computed = EXAMPLE.replace("scale={320}", "scale={160 * 2}");
    const { host, saved } = pane(computed);
    const manifest = JSON.parse((await host.readFile("Chokepoints.geo.tsx"))!);
    expect(manifest.data.defaultCamera.scale).toBe(320);
    manifest.data.defaultCamera.scale = 400;
    await expect(host.writeFile("Chokepoints.geo.tsx", JSON.stringify(manifest))).rejects.toThrow(/scale is computed by `160 \* 2` in line \d+/);
    expect(saved).toEqual([]);
  });

  it("an empty manifest opens as a new project does", async () => {
    const { host } = pane("");
    const parsed = parseGeoProject((await host.readFile("Chokepoints.geo.tsx"))!);
    expect(parsed.ok).toBe(true);
  });

  it("a new project is a manifest in code that opens with the new project's defaults", async () => {
    const { host } = pane(makeGeoProjectCode("Straits", "2026-10-05T00:00:00.000Z"));
    const parsed = parseGeoProject((await host.readFile("Chokepoints.geo.tsx"))!);
    expect(parsed.ok && parsed.data).toEqual(NEW_PROJECT_DATA);
    expect(JSON.parse((await host.readFile("Chokepoints.geo.tsx"))!).name).toBe("Straits");
  });

  it("a manifest that is not code is no geo project", async () => {
    const surface = { source: { read: async () => new TextEncoder().encode("{}") } } as unknown as GeoSurface;
    const host = new WorkbenchGeoHost(() => surface, "Old.geo.json", "", async (input) => runCodeSource(input));
    await expect(host.readFile("Old.geo.json")).rejects.toThrow(/a geo project is code/);
  });

  it("writes a project's other files by what they are: a saved world is code, an import's rows are JSON", async () => {
    const written: { path: string; type?: string }[] = [];
    const surface = {
      source: { read: async () => new TextEncoder().encode(EXAMPLE) },
      onSave: async () => {},
      writeSibling: async (path: string, _data: unknown, contentType?: string) => {
        written.push({ path, ...(contentType ? { type: contentType } : {}) });
      },
      readFileById: async () => null,
    } as unknown as GeoSurface;
    const host = new WorkbenchGeoHost(() => surface, "Chokepoints.geo.tsx", "", async (input) => runCodeSource(input));
    await host.writeFile("worlds/hormuz/world.tsx", 'export default () => <world name="x" />;\n');
    await host.writeFile("datasets/oil.dataset", '{\n  "name": "oil"\n}\n');
    expect(written).toEqual([
      { path: "worlds/hormuz/world.tsx", type: "text/plain" },
      { path: "datasets/oil.dataset", type: "application/json" },
    ]);
  });

  it("reads a project's shock as the envelope its code declares, and writes an edit back into that code", async () => {
    const SHOCK = readFileSync(new URL("../../../../../working/home+org-commandagi+Demos/Chokepoint severity/scenarios/hormuz-closure/shocks/closure.shock.tsx", import.meta.url), "utf8");
    const files: Record<string, string> = { "studies/scenarios/hormuz/shocks/closure.shock.tsx": SHOCK };
    const written: { path: string; type?: string }[] = [];
    const surface = {
      source: { read: async () => new TextEncoder().encode(EXAMPLE) },
      onSave: async () => {},
      readFileById: async (path: string) => (path in files ? new TextEncoder().encode(files[path]) : null),
      writeSibling: async (path: string, data: string, contentType?: string) => {
        written.push({ path, ...(contentType ? { type: contentType } : {}) });
        files[`studies/${path}`] = data;
      },
    } as unknown as GeoSurface;
    const host = new WorkbenchGeoHost(() => surface, "studies/Chokepoints.geo.tsx", "studies", async (input) => runCodeSource(input));
    const path = "studies/scenarios/hormuz/shocks/closure.shock.tsx";
    const shock = JSON.parse((await host.readFile(path))!);
    expect(shock).toMatchObject({ type: "geoeconomics/event", name: "closure", data: { eventType: "route-disruption", targets: ["cp-hormuz"], magnitude: 0.7 } });
    await host.writeFile(path, JSON.stringify({ ...shock, updatedAt: "2026-11-06T09:00:00.000Z", data: { ...shock.data, magnitude: 0.9 } }));
    expect(written).toEqual([{ path: "scenarios/hormuz/shocks/closure.shock.tsx", type: "text/plain" }]);
    expect(files[path]).toBe(SHOCK.replace("magnitude={0.7}", "magnitude={0.9}"));
  });
});
