/**
 * The lens door's client (docs/matrix/lenses.md § the door): the catalog, the region index, a lens and a region set,
 * each asked once and kept for the page, decoded into geo-core's shapes. `get(file)` is how a host reaches the door:
 * the Matrix app through its site's data door, a workbench page through the public door
 * (`/platform/public/public/lenses/<file>`, no credential).
 */
import type { LensDefinition, LensFile, LensCoverage, Legend, RegionIndex, LensSource } from "@commandagi/geo-core/lens";
import { REGION_SETS, RegionLookup, regionsOfTopology, type Region, type RegionSet, type Topology } from "@commandagi/geo-core/lens-regions";

/** A catalog entry: the definition and its last build. */
export type CatalogLens = LensDefinition & {
  readonly built: { readonly at: string; readonly periods: number; readonly defaultPeriod: string | null; readonly coverage: LensCoverage; readonly legend: Legend } | null;
  readonly error?: string;
};

export interface LensCatalog {
  readonly builtAt: string;
  readonly lenses: readonly CatalogLens[];
  readonly regions: Readonly<Record<RegionSet, LensSource>>;
}

export interface LensDoor {
  catalog(): Promise<LensCatalog>;
  index(): Promise<RegionIndex>;
  lens(id: string): Promise<LensFile>;
  regions(set: RegionSet): Promise<{ regions: Region[]; lookup: RegionLookup }>;
}

export function createLensDoor(get: (file: string) => Promise<unknown>): LensDoor {
  const kept = new Map<string, Promise<unknown>>();
  const once = <T>(file: string, map: (body: unknown) => T): Promise<T> => {
    let p = kept.get(file) as Promise<T> | undefined;
    if (!p) {
      p = get(file).then(map);
      // A failed ask is asked again next time, never kept.
      p.catch(() => kept.delete(file));
      kept.set(file, p);
    }
    return p;
  };
  return {
    catalog: () => once("", (b) => b as LensCatalog),
    index: () => once("index.json", (b) => b as RegionIndex),
    lens: (id) => once(`${id}.json`, (b) => b as LensFile),
    regions: (set) =>
      once(`regions/${set}.json`, (b) => {
        const regions = regionsOfTopology(b as Topology, REGION_SETS[set].object, REGION_SETS[set].idOf);
        return { regions, lookup: new RegionLookup(regions) };
      }),
  };
}
