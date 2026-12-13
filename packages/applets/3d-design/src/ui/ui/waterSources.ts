// What the viewer's water reads besides the terrain: the hour's predicted tide and CUDEM's bed
// (docs/worlds-and-runs.md § water). The page asks only its own origin, so both come through the platform's water door
// (`/platform/v1/matrix/water/…`, api-worker data/matrix-water.ts), which asks NOAA CO-OPS, the Hong Kong Observatory
// and NOAA NCEI.

import { CUDEM_BASE, CudemTile, cudemFileFor, type RangeSource } from "@commandagi/geo-core/cudem";
import { loadTidePoints, tideRequestsFor, type TidePoint, type TideRequests } from "@commandagi/geo-core/tide";

const DOOR = "/platform/v1/matrix/water";
export const TIDE_WAIT_MS = 4000;

/** A tide the door answered: its points, the station and source, and when the door fetched them. */
export interface TideAnswer {
  points: TidePoint[];
  source: TideRequests;
  fetchedAt: string;
}

/** The predicted tide at a place and instant, or null where no station is in range; throws when the door or the source does not answer. */
export async function fetchTide(latDeg: number, lonDeg: number, instantMs: number, doFetch: typeof fetch = (input, init) => fetch(input, init)): Promise<TideAnswer | null> {
  const want = tideRequestsFor(latDeg, lonDeg, instantMs);
  if (!want) return null;
  const q = new URLSearchParams({ lat: String(latDeg), lon: String(lonDeg), instant: new Date(instantMs).toISOString() });
  const res = await doFetch(`${DOOR}/tide?${q}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`the tide door answered ${res.status}`);
  const body = (await res.json()) as { answers: unknown[]; fetchedAt: string };
  const got = await loadTidePoints(latDeg, lonDeg, instantMs, async (url) => body.answers[want.requests.findIndex((r) => r.url === url)]);
  return got ? { ...got, fetchedAt: body.fetchedAt } : null;
}

/** CUDEM's blocks by byte range through the door, deflate undone by the browser. */
const cudemRange = (doFetch: typeof fetch): RangeSource => ({
  async range(url, start, length) {
    const q = new URLSearchParams({ file: url.slice(CUDEM_BASE.length + 1), start: String(start), length: String(length) });
    const res = await doFetch(`${DOOR}/cudem?${q}`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`the CUDEM door answered ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  },
  async inflate(bytes) {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  },
});

/** The bed under the water: the CUDEM files that cover a tile, their blocks loaded one tile at a time. */
export class CudemBed {
  private list: Promise<string> | null = null;
  private readonly files = new Map<string, Promise<CudemTile | null>>();
  private readonly src: RangeSource;
  private readonly doFetch: typeof fetch;
  /** Blocks of CUDEM read, for the stats. */
  blocks = 0;
  constructor(doFetch: typeof fetch = (input, init) => fetch(input, init)) {
    this.doFetch = doFetch;
    this.src = cudemRange(doFetch);
  }

  private index(): Promise<string> {
    this.list ??= this.doFetch(`${DOOR}/cudem?list=1`).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`the CUDEM index answered ${r.status}`))));
    return this.list;
  }

  private open(latDeg: number, lonDeg: number): Promise<CudemTile | null> {
    return this.index()
      .then((list) => {
        const url = cudemFileFor(list, latDeg, lonDeg);
        if (!url) return null;
        if (!this.files.has(url)) this.files.set(url, CudemTile.open(url, this.src).catch(() => null));
        return this.files.get(url)!;
      })
      .catch(() => null);
  }

  /** Loads the blocks that a box (degrees) touches, one file after another; the files that hold them, empty where CUDEM has none. */
  async load(south: number, west: number, north: number, east: number): Promise<CudemTile[]> {
    const opened = await Promise.all([[south, west], [south, east], [north, west], [north, east], [(south + north) / 2, (west + east) / 2]].map(([la, lo]) => this.open(la!, lo!)));
    const tiles = [...new Set(opened.filter((t): t is CudemTile => !!t))];
    for (const t of tiles) this.blocks += await t.load(south, west, north, east).catch(() => 0);
    return tiles;
  }
}
