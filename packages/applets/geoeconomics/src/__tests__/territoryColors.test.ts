import { describe, expect, it } from "vitest";
import {
  greedyColoring,
  territoryFills,
  territoryLayer,
  territoryPalette,
  TERRITORY_LAYERS,
  TERRITORY_PALETTES,
  type TerritoryFeature,
} from "../territoryColors";

/** Undirected adjacency from an edge list. */
function graph(n: number, edges: Array<[number, number]>): number[][] {
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const [a, b] of edges) {
    adj[a]!.push(b);
    adj[b]!.push(a);
  }
  return adj;
}

describe("territory graph colouring", () => {
  it("gives no two adjacent territories the same slot on a planar map", () => {
    // A wheel (a hub touching every spoke, spokes in a ring) is planar and forces real work: the hub
    // must differ from all five spokes and the spokes from each other around the ring.
    const edges: Array<[number, number]> = [];
    for (let i = 1; i <= 5; i++) {
      edges.push([0, i]);
      edges.push([i, (i % 5) + 1]);
    }
    const adj = graph(6, edges);
    const slots = TERRITORY_PALETTES[1]!.colors.length;
    const coloring = greedyColoring(adj, slots);
    for (let v = 0; v < adj.length; v++) {
      expect(coloring[v]).toBeGreaterThanOrEqual(0);
      for (const u of adj[v]!) expect(coloring[u]).not.toBe(coloring[v]);
    }
  });

  it("is deterministic — the same world colours the same way every render", () => {
    const adj = graph(8, [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 0],
      [0, 2],
      [4, 5],
      [5, 6],
      [6, 4],
      [1, 5],
      [3, 6],
    ]);
    const a = greedyColoring(adj, 5);
    const b = greedyColoring(adj, 5);
    expect(a).toEqual(b);
  });

  it("colours an isolated territory and never leaves a hole", () => {
    const coloring = greedyColoring(graph(3, [[0, 1]]), 4);
    expect(coloring.every((c) => c >= 0)).toBe(true);
  });

  it("falls back to the least-used neighbouring slot when the palette is too small to succeed", () => {
    // A triangle needs three slots; with two, one edge must repeat — but nothing may be left uncoloured.
    const coloring = greedyColoring(
      graph(3, [
        [0, 1],
        [1, 2],
        [2, 0],
      ]),
      2,
    );
    expect(coloring.every((c) => c >= 0 && c < 2)).toBe(true);
  });

  it("`none` is the absence of a palette, not an empty one that colours everything alike", () => {
    expect(territoryPalette("none").colors).toHaveLength(0);
    expect(territoryPalette(undefined).id).toBe("none");
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Territorial layers — what counts as ONE territory is a choice, and the fill and the outline make it
// separately
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** France, Germany and Türkiye: FR–DE are neighbours in the same world region, DE–TR are neighbours in
 *  different ones. Real ISO codes, because the region grouping is real data, not a fixture. */
const FR: TerritoryFeature = { id: 250, iso: "FR" };
const DE: TerritoryFeature = { id: 276, iso: "DE" };
const TR: TerritoryFeature = { id: 792, iso: "TR" };
const THREE = [FR, DE, TR];
const CHAIN = [[1], [0, 2], [1]]; // FR–DE, DE–TR

describe("territorial layers", () => {
  it("offers the layers the DATA can actually populate and no others", () => {
    // Bounded by the geometry the project carries: one polygon set (Natural Earth countries) and one
    // grouping attribute over it (`CountryGeo.region`). Blocs, biomes and custom territories would each
    // need a source, and a layer that resolves to nothing teaches the reader the map is broken.
    expect(TERRITORY_LAYERS.map((l) => l.id)).toEqual(["nation", "region"]);
  });

  it("makes every country its own territory under `nation`", () => {
    const nation = territoryLayer("nation");
    expect(nation.territoryOf(FR)).not.toBe(nation.territoryOf(DE));
  });

  it("puts two countries of one world region in ONE territory under `region`", () => {
    const region = territoryLayer("region");
    expect(region.territoryOf(FR)).toBe(region.territoryOf(DE));
    expect(region.territoryOf(DE)).not.toBe(region.territoryOf(TR));
  });

  it("leaves a country the bundled data does not place as its own territory, never in a catch-all", () => {
    // A catch-all group would draw every unplaced country as one bloc with one tone and no borders
    // between them — an invented territory that reads exactly like a real one.
    const region = territoryLayer("region");
    const a = region.territoryOf({ id: 1, iso: "ZZ" });
    const b = region.territoryOf({ id: 2, iso: "YY" });
    const unnamed = region.territoryOf({ id: 3 });
    expect(new Set([a, b, unnamed]).size).toBe(3);
  });

  it("names an unknown layer id as the national one rather than colouring nothing", () => {
    expect(territoryLayer("biome").id).toBe("nation");
    expect(territoryLayer(undefined).id).toBe("nation");
  });
});

describe("territory fills", () => {
  const mono = TERRITORY_PALETTES.find((p) => p.id === "mono")!;

  it("gives one tone to a whole territory and a different one to its neighbours", () => {
    const fills = territoryFills(THREE, CHAIN, territoryLayer("region"), mono)!;
    expect(fills[0]).toBe(fills[1]); // FR and DE are one region
    expect(fills[1]).not.toBe(fills[2]); // and it borders another
  });

  it("separates the same two countries when the FILL layer is national", () => {
    const fills = territoryFills(THREE, CHAIN, territoryLayer("nation"), mono)!;
    expect(fills[0]).not.toBe(fills[1]);
    expect(fills[1]).not.toBe(fills[2]);
  });

  it("does not treat two polygons of ONE territory as adjacent — an internal border is not a border", () => {
    // With the region layer the FR–DE edge is internal, so the whole of Europe here can take one slot.
    const fills = territoryFills(THREE, CHAIN, territoryLayer("region"), mono)!;
    expect(new Set(fills).size).toBe(2);
  });

  it("returns the ABSENCE of a colouring for the `none` palette, not a list of blanks", () => {
    expect(
      territoryFills(THREE, CHAIN, territoryLayer("nation"), territoryPalette("none")),
    ).toBeNull();
  });

  it("is deterministic — the same world colours the same way every render", () => {
    const a = territoryFills(THREE, CHAIN, territoryLayer("region"), mono);
    const b = territoryFills(THREE, CHAIN, territoryLayer("region"), mono);
    expect(a).toEqual(b);
  });

  it("colours every polygon, including one no neighbour list mentions", () => {
    const fills = territoryFills(
      [...THREE, { id: 36, iso: "AU" }],
      CHAIN,
      territoryLayer("nation"),
      mono,
    )!;
    expect(fills).toHaveLength(4);
    expect(fills.every((c) => typeof c === "string" && c.length > 0)).toBe(true);
  });
});
