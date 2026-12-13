// OCCT behind the Geometry boundary: OCCT 8.0.1 through our occt-wasm build (the one the 3D service runs), through
// OccApiImpl and OccGeometry, the same code the service uses, loaded as the service loads it
// (`packages/applets/3d-design/eval/src/occ.ts`).
import { readFileSync } from "node:fs";
import { loadOcct } from "../../../eval/src/occ";
import { OccApiImpl } from "../../../src/ui/kernel/occ/impl";
import { OccGeometry } from "../../../src/ui/model/geometry-occ";

/** The occt-wasm build the 3D service pins: our package's version from its URL (the package exports no package.json). */
const pinned = (): string => {
  const spec = JSON.parse(readFileSync(new URL("../../../eval/package.json", import.meta.url), "utf8")).dependencies["occt-wasm"] as string;
  return /occt-wasm-([^/]+)\.tgz$/.exec(spec)?.[1] ?? spec;
};

export async function occtEngine(): Promise<OccGeometry> {
  const api = new OccApiImpl(await loadOcct());
  return new OccGeometry(api, { engine: "occt", build: `OCCT 8.0.1 (occt-wasm ${pinned()})` });
}
