/**
 * **Territory rendering** — what the map's land looks like when no layer is encoding anything into it.
 *
 * A world map with every layer off is a field of identical grey polygons: legible as "land", useless for
 * telling one territory from the next, and actively misleading the moment a partial layer covers half of
 * them (the uncovered half reads as a category rather than as absence). So the basemap gets its own
 * colouring, chosen from a small set and applied ONLY where no layer has already spoken.
 *
 * The colouring is a real **graph colouring**: territories are the vertices, shared borders the edges, and
 * a greedy Welsh–Powell pass (highest degree first) assigns each territory a palette slot none of its
 * neighbours holds. That is the four-colour theorem put to work — with four or more slots a planar map is
 * always colourable, so no two adjacent territories ever share a tone and every border is readable without
 * drawing a heavier stroke over the whole world.
 *
 * Ordering matters for stability: vertices are broken out of ties by id, so the same world always produces
 * the same colouring and a re-render never reshuffles the map under the reader.
 *
 * ## What a "territory" is, is a CHOICE — and the fill and the outline make it separately
 *
 * The colouring above used to be hardcoded to one notion of territory (a country polygon), which quietly
 * decided three things at once: what gets a tone, what counts as adjacent, and where a border is drawn.
 * They are three consequences of ONE question — *which territorial layer am I looking at?* — and it has
 * more than one honest answer, so it is asked twice: once for the FILL and once for the OUTLINE. Fill by
 * region while outlining nations reads "these countries are one bloc, and here are its members"; fill by
 * nation while outlining regions reads the opposite. Neither is expressible with a single choice, and the
 * generalisation is one interface with a lookup in it rather than a branch in the renderer.
 *
 * **What actually exists to choose between today** — this list is bounded by the geometry the project
 * carries, not by the mechanism. `land.ts` decodes exactly ONE polygon set (Natural Earth countries), and
 * `@commandagi/app-geoeconomics/world` carries one grouping attribute over it (`CountryGeo.region`). So there are
 * two real territorial layers, `nation` and `region`, and no others are invented here: blocs, biomes,
 * subnational units and user-drawn territories would each need a source, and a layer that resolves to
 * nothing would teach the reader that the map is broken. A new layer is a new entry in
 * {@link TERRITORY_LAYERS} the day its data lands — nothing in the renderer changes.
 */
import { COUNTRIES } from "./world";

/**
 * A named basemap palette. `none` is the absence of one — the neutral land fill the map has always had.
 *
 * The palette carries an `id` and its tones and NO WORDS: what a reader is shown for `atlas` is a
 * message the control that offers it looks up (`GeoStudio.tsx`, `controls.palette.options.<id>`), so
 * the same list serves every locale instead of freezing English into a colour table.
 */
export interface TerritoryPalette {
  id: string;
  /** Ordered colour slots. Four is the theoretical minimum for a planar map; more gives a softer field. */
  colors: string[];
}

export const TERRITORY_PALETTES: TerritoryPalette[] = [
  { id: "none", colors: [] },
  {
    // The house default: the monochrome system, four steps apart enough to separate a shared border.
    id: "mono",
    colors: ["#e7e7e3", "#d8d8d3", "#c8c8c2", "#b7b7b1", "#a7a7a1"],
  },
  {
    id: "paper",
    colors: ["#efe7d9", "#e2d6c2", "#d3c4ab", "#c3b195", "#b39e80"],
  },
  {
    id: "atlas",
    colors: ["#cfd9d6", "#d9d2c4", "#c8ccd8", "#dbd0d0", "#cdd8c9"],
  },
  {
    id: "slate",
    colors: ["#5d646c", "#6b737b", "#79818a", "#878f98", "#959da6"],
  },
];

export function territoryPalette(id: string | undefined): TerritoryPalette {
  return TERRITORY_PALETTES.find((p) => p.id === id) ?? TERRITORY_PALETTES[0]!;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Territorial layers — WHICH partition of the world the fill and the outline each speak about
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** One country polygon, as the territory machinery needs to see it: its Natural Earth numeric id and the
 *  ISO alpha-2 the datasets key on, when our ISO table carries one for it. */
export interface TerritoryFeature {
  id: number;
  iso?: string;
}

/**
 * A **territorial layer**: one way of partitioning the world's polygons into territories.
 *
 * `territoryOf` is the whole of it. Two polygons in the same territory share a tone, are never treated as
 * neighbours, and have no border drawn between them; two in different territories get different tones and
 * a border. Fill and outline each pick a layer independently.
 */
export interface TerritoryLayer {
  id: string;
  /** The territory key a polygon belongs to under this layer. Never empty — an unplaced polygon is its
   *  own territory rather than joining a catch-all group that would read as a real bloc. */
  territoryOf(feature: TerritoryFeature): string;
}

/** ISO alpha-2 → the world region `@commandagi/app-geoeconomics` places it in. The only grouping attribute the
 *  bundled world data carries, and therefore the only non-national territory that is not invented. */
const ISO_TO_REGION = new Map(COUNTRIES.map((c) => [c.iso, c.region]));

/**
 * The layers, as ids and partition functions only. Their names and the sentence explaining where each
 * grouping comes from live in the catalog under `controls.territoryLayers.<id>`, read by whichever
 * control offers them — a new layer is a new entry here plus its two messages, and no renderer changes.
 */
export const TERRITORY_LAYERS: TerritoryLayer[] = [
  {
    id: "nation",
    territoryOf: (f) => f.iso ?? `#${f.id}`,
  },
  {
    id: "region",
    territoryOf: (f) => {
      const region = f.iso ? ISO_TO_REGION.get(f.iso) : undefined;
      return region ?? (f.iso ? `nation:${f.iso}` : `#${f.id}`);
    },
  },
];

export function territoryLayer(id: string | undefined): TerritoryLayer {
  return TERRITORY_LAYERS.find((l) => l.id === id) ?? TERRITORY_LAYERS[0]!;
}

/**
 * Colour a set of polygons by territory: group them with `layer`, lift the polygon adjacency to a
 * TERRITORY adjacency, graph-colour that, and hand each polygon its territory's tone.
 *
 * Returns `null` for a palette with no slots (`none`) — the absence of a colouring, which the renderer
 * draws as its neutral land fill. It is not an array of nulls: "no palette" is one fact about the map, not
 * one fact per country.
 */
export function territoryFills(
  features: readonly TerritoryFeature[],
  neighbors: readonly (readonly number[])[],
  layer: TerritoryLayer,
  palette: TerritoryPalette,
): string[] | null {
  if (palette.colors.length === 0) return null;
  const keys = features.map((f) => layer.territoryOf(f));
  const index = new Map<string, number>();
  for (const key of keys) if (!index.has(key)) index.set(key, index.size);

  const adjacency: Set<number>[] = Array.from({ length: index.size }, () => new Set<number>());
  for (let i = 0; i < features.length; i++) {
    const a = index.get(keys[i]!)!;
    for (const j of neighbors[i] ?? []) {
      const other = keys[j];
      if (other === undefined) continue;
      const b = index.get(other)!;
      // Two polygons of the SAME territory are not neighbours of it — an internal border is not a border.
      if (a === b) continue;
      adjacency[a]!.add(b);
      adjacency[b]!.add(a);
    }
  }

  const slots = greedyColoring(
    adjacency.map((set) => Array.from(set).sort((x, y) => x - y)),
    palette.colors.length,
  );
  return keys.map((key) => palette.colors[slots[index.get(key)!] ?? 0] ?? palette.colors[0]!);
}

/**
 * Greedy graph colouring (Welsh–Powell) over an adjacency list: vertices in descending degree order, each
 * taking the lowest-indexed slot no neighbour already holds. Returns a slot index per vertex.
 *
 * `slots` bounds the palette; when a vertex genuinely cannot avoid every neighbour (only possible if the
 * palette has fewer than four slots, or the adjacency is not planar) it takes the least-used slot among
 * its neighbours rather than failing — a repeated tone somewhere is better than an uncoloured hole.
 */
export function greedyColoring(adjacency: number[][], slots: number): number[] {
  const n = adjacency.length;
  const assigned = new Array<number>(n).fill(-1);
  if (slots <= 0) return assigned;
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => (adjacency[b]?.length ?? 0) - (adjacency[a]?.length ?? 0) || a - b,
  );
  for (const v of order) {
    const taken = new Set<number>();
    for (const u of adjacency[v] ?? []) if (assigned[u]! >= 0) taken.add(assigned[u]!);
    let slot = -1;
    for (let c = 0; c < slots; c++) {
      if (!taken.has(c)) {
        slot = c;
        break;
      }
    }
    if (slot < 0) {
      // Every slot is adjacent — take the one used fewest times among the neighbours.
      const counts = new Array<number>(slots).fill(0);
      for (const u of adjacency[v] ?? []) if (assigned[u]! >= 0) counts[assigned[u]!]!++;
      slot = counts.indexOf(Math.min(...counts));
    }
    assigned[v] = slot;
  }
  return assigned;
}
