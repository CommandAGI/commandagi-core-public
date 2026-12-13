/**
 * THE GROUND'S SHARE OF THE PAGE'S CONNECTIONS. A browser opens at most six HTTP/1.1 connections to one origin (a local
 * host and a local platform are plain http, so they are one origin), and every ground request goes to it: elevation
 * tiles, orthophotos and their frame catalogs, features, buildings and trees. A tile of elevation takes 0.1 s at the door;
 * a photo or a catalog entry asks USGS or EOX through it and takes 5 s to 120 s. Without a rule, slow photo requests hold
 * all six connections and the elevation requests wait behind them: on 2026-11-07 the terrain tiles of the ride journey
 * came in at 26 s each (median) while the door answered each in under a second, and 37 tiles loaded in 180 s.
 *
 * Two lanes. `heights` is the ground itself; `photos` is everything that dresses it. Together they hold at most `TOTAL`
 * connections (one is left for the page's other calls, the track poll for one); `photos` hold at most `TOTAL -
 * HEIGHTS_RESERVED`, so a slow photo never takes the connections the next height tile needs. A lane's requests start in
 * the order they were asked.
 *
 * A third lane, `water`, is the features a water mask reads: the ground's shape, but from Overpass where our extract
 * has no tile, so as slow as a photo. It runs one at a time inside the photos' share, and a freed connection of that
 * share goes to it before the next photo. In the photos' lane it waited behind every photo (the bay drew NAIP's glint,
 * 2026-11-07); in the heights' lane, two at a time, it held the reserve and the page's own calls waited: a save over
 * Hong Kong did not finish in 30 s, four runs of five (2026-11-07).
 *
 * A fourth lane, `features`, is what is drawn on the ground rather than what dresses it: buildings, trees, street lamps
 * and the night's lights. Buildings and trees come from Overpass or are derived, 5 s to 120 s each. In the photos' lane
 * they held the three slow connections and a Hong Kong ride's orthophotos did not arrive in 8 minutes (102 of 105 drawn
 * tiles bare, 2026-11-07 night). One at a time, and last in the order, so a photo never waits behind more than one. A
 * waiting feature with none running takes the next freed slow connection, and a second runs while no photo and no water
 * request waits: a ride over Hong Kong's harbour drew 7 building tiles in minutes and none of the towers on the shore
 * ahead (2026-11-07).
 *
 * A fifth, `buildings`, takes the buildings out of `features` with the same rules, and goes before it: the cloud answers
 * a building tile in 0.03 to 2 s and a tree tile in 3 to 19 s or not at all, and in one lane each tree request held the
 * buildings back until it was let go at 30 s (the ride journey's request timings over Hong Kong, 2026-11-07).
 *
 * A standing lane's connection is kept for it while its tiles wait (the page queues 8 building tiles). With the page's 2
 * tiles a selection, a building request that settled gave its connection to the next photo before the next building tile
 * was asked, and waited 30 to 50 s for an EOX photo to free another: the harbour's 155 building requests, each answered
 * in 0.1 s, started over 160 s and the towers stood at 175 s (2026-11-07). Two at a time while photos waited starved the
 * photos instead: a cold tile takes the cloud 2 s to fill, and 202 of 224 drawn tiles waited for their photo (2026-11-07).
 *
 * What ended that: a slow file no longer holds a connection. A request says it can wait (`PENDING_HEADER`), and the
 * local host's and the api worker's door (geo-core pending-answer) answer 202 at once for a file still coming from upstream (one fetch a file, in the background), and
 * the file itself when asked again (`groundFetch` asks again after `Retry-After`, with no connection held in between).
 * Every request then takes a connection for milliseconds, and the buildings have a budget of their own: two at once
 * while photos wait (`BUILDINGS_AT_ONCE`), three when none does. One at a time, the harbour's 241 building requests
 * (answered in a median 11 ms) started over 131 s after the ride opened (2026-11-07, r4). Over HTTP/2 or HTTP/3 the browser
 * multiplexes one connection and has no limit of six, so there the page's share is `MULTIPLEXED_CONNECTIONS` (`pageConnections`).
 */
import { PENDING_HEADER } from "@commandagi/geo-core/pending-answer";

export type GroundLane = "heights" | "water" | "photos" | "buildings" | "features";
/** The lanes of what stands on the ground, each with the rules above. */
const STANDING = ["buildings", "features"] as const;
type Standing = (typeof STANDING)[number];

export const TOTAL_CONNECTIONS = 5;
/** The page's share over HTTP/2 or HTTP/3: one connection, many streams (a browser opens about 100 to one origin). */
export const MULTIPLEXED_CONNECTIONS = 16;
export const HEIGHTS_RESERVED = 2;
export const WATER_AT_ONCE = 1;
export const FEATURES_AT_ONCE = 1;
export const FEATURES_IDLE_AT_ONCE = 2;
export const BUILDINGS_AT_ONCE = 2;
export const BUILDINGS_IDLE_AT_ONCE = 3;
/** The slow connections that stay the photos' while a photo waits, whatever the standing lanes queue. */
export const PHOTOS_KEPT = 1;
/** What a standing lane may run at once while photos or water wait (`busy`), and while none does (`idle`). */
export type StandingBudget = Record<Standing, { busy: number; idle: number }>;
export const STANDING_BUDGET: StandingBudget = {
  buildings: { busy: BUILDINGS_AT_ONCE, idle: BUILDINGS_IDLE_AT_ONCE },
  features: { busy: FEATURES_AT_ONCE, idle: FEATURES_IDLE_AT_ONCE },
};
/** Over HTTP/2: the same rules, each standing lane's budget three times as wide. */
const MULTIPLEXED_BUDGET: StandingBudget = {
  buildings: { busy: 3 * BUILDINGS_AT_ONCE, idle: 3 * BUILDINGS_IDLE_AT_ONCE },
  features: { busy: 3 * FEATURES_AT_ONCE, idle: 3 * FEATURES_IDLE_AT_ONCE },
};

export class GroundConnections {
  private running: Record<GroundLane, number> = { heights: 0, water: 0, photos: 0, buildings: 0, features: 0 };
  private waiting: { lane: GroundLane; start: () => void }[] = [];

  constructor(
    private readonly total = TOTAL_CONNECTIONS,
    private readonly heightsReserved = HEIGHTS_RESERVED,
    private readonly budget: StandingBudget = STANDING_BUDGET,
  ) {}

  /** How many requests of each lane run now and how many wait. */
  state(): { running: Record<GroundLane, number>; waiting: number } {
    return { running: { ...this.running }, waiting: this.waiting.length };
  }

  private allows(lane: GroundLane): boolean {
    const slow = this.running.water + this.running.photos + this.running.buildings + this.running.features;
    if (this.running.heights + slow >= this.total) return false;
    if (lane === "heights") return true;
    if (slow >= this.total - this.heightsReserved) return false;
    // The last slow connections are the waiting standing lanes', up to their budget: photos queue for the whole of a
    // ride, and every freed connection went to the next photo while building tiles waited for minutes (Hong Kong,
    // 2026-11-07).
    let starved = 0;
    for (const l of STANDING) starved += Math.max(0, Math.min(this.waiting.filter((w) => w.lane === l).length, this.budget[l].busy - this.running[l]));
    // And one of them is the photos' while a photo waits: where both standing lanes queue for the whole view (423
    // building tiles in view at the Presidio, each asked again while it is pending), their budgets are the whole slow
    // share, and no photo started (12 of 223 drawn tiles in their own photo after 7 minutes, 2026-11-24).
    if (lane === "photos") return slow < this.total - this.heightsReserved - starved || this.running.photos < PHOTOS_KEPT;
    if (lane === "water") return this.running.water < WATER_AT_ONCE;
    // A standing lane leaves that connection to the waiting photo, and one to the other standing lane when it waits
    // with none running: with three slow connections and all three lanes waiting, each has one. (When the photo's
    // connection came out of the features' alone, no tree tile started: the Presidio drew no tree, 2026-11-24.)
    let kept = this.running.photos < PHOTOS_KEPT && this.waiting.some((w) => w.lane === "photos") ? PHOTOS_KEPT : 0;
    for (const l of STANDING) if (l !== lane && this.running[l] === 0 && this.waiting.some((w) => w.lane === l)) kept++;
    if (kept > 0 && this.running[lane] > 0 && slow >= this.total - this.heightsReserved - kept) return false;
    if (this.running[lane] < this.budget[lane].busy) return true;
    return this.running[lane] < this.budget[lane].idle && !this.waiting.some((w) => w.lane === "photos" || w.lane === "water");
  }

  /** Runs `task` when its lane has a connection, and gives the connection back when it settles. */
  run<T>(lane: GroundLane, task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.running[lane]++;
        task().then(resolve, reject).finally(() => {
          this.running[lane]--;
          this.pump();
        });
      };
      if (this.allows(lane) && !this.waiting.some((w) => w.lane === lane)) start();
      else this.waiting.push({ lane, start });
    });
  }

  /** The earliest waiting request of every lane that can start now starts (heights, water, photos, buildings, then features). */
  private pump(): void {
    for (const lane of ["heights", "water", "photos", "buildings", "features"] as const) {
      for (;;) {
        const i = this.waiting.findIndex((w) => w.lane === lane);
        if (i < 0 || !this.allows(lane)) break;
        this.waiting.splice(i, 1)[0]!.start();
      }
    }
  }
}

/** Whether a page that came over `protocol` (its navigation's `nextHopProtocol`) shares one multiplexed connection. */
export function multiplexed(protocol: string | undefined): boolean {
  return protocol === "h2" || protocol === "h2c" || protocol === "h3" || !!protocol?.startsWith("h3-");
}

/** The share for a page that came over `protocol`: over HTTP/2 or HTTP/3 a wider one (the hosted workbench). */
export function pageConnections(protocol: string | undefined): GroundConnections {
  return multiplexed(protocol) ? new GroundConnections(MULTIPLEXED_CONNECTIONS, HEIGHTS_RESERVED, MULTIPLEXED_BUDGET) : new GroundConnections();
}

/** Height tiles and photos the ground layer has in flight at once (./terrainLayer). */
export type FetchLimits = { heights: number; photos: number };

/**
 * The layer's limits for a page that came over `protocol`: over HTTP/1.1 the six connections; over HTTP/2 or HTTP/3 the
 * page's multiplexed share, with the photos leaving the heights their reserve. A photo in flight is mostly waiting (its
 * file pending at the door, its decoding, the page's next free turn) and holds a connection for milliseconds, so over
 * HTTP/1.1 twice the six are in flight: the lanes still meter the connections. At six on HTTP/3 the first view of East
 * Peak asked its 300 tiles six at a time while the connection had room for all of them (2026-11-13,
 * docs/research/matrix-performance.md); the lanes above still share the connections between the layers.
 */
export function pageFetchLimits(protocol: string | undefined): FetchLimits {
  return multiplexed(protocol)
    ? { heights: MULTIPLEXED_CONNECTIONS, photos: MULTIPLEXED_CONNECTIONS - HEIGHTS_RESERVED }
    : { heights: TOTAL_CONNECTIONS + 1, photos: 2 * (TOTAL_CONNECTIONS + 1) };
}

const pageProtocol =
  typeof performance !== "undefined" && performance.getEntriesByType
    ? (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.nextHopProtocol
    : undefined;

/** The page's one share of connections. */
export const groundConnections = pageConnections(pageProtocol);

/** The ground layer's limits on this page. */
export const groundFetchLimits = pageFetchLimits(pageProtocol);

/** The header a request says it can wait with: the door may answer 202 while the file comes from upstream (geo-core pending-answer). */
export { PENDING_HEADER };
/** How long a pending file is asked after in all (when the caller gives no `letGoMs`), and the longest wait between asks. */
export const PENDING_GIVE_UP_MS = 180_000;
const PENDING_WAIT_MAX_MS = 4_000;

/** A ground request's answer as plain data: what crosses from the ground worker (./groundWorker.ts) to the page. */
export interface GroundAnswer {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ArrayBuffer | null;
  /** A photo asked as a picture (`groundPhoto`): decoded where the request was made, its rows from the south; then `body` is null. */
  image?: ImageBitmap;
}

/**
 * A ground request that holds its connection until the whole body has come (a body still arriving holds the connection
 * too, so the share is given back only then). The answer is the same status, headers and bytes. `letGoMs`: the request
 * is given up this long after it starts (not while it waits for a connection), so one that never answers does not hold
 * its lane: two building and tree requests held the features lane for minutes over Hong Kong (2026-11-07).
 *
 * A door that answers 202 with `PENDING_HEADER` is fetching the file: it is asked again after its `Retry-After` (a
 * little longer each time, at most `PENDING_WAIT_MAX_MS`), with no connection held while waiting, for `letGoMs` in all
 * (else `PENDING_GIVE_UP_MS`). The heights' lane does not ask to wait: its door answers every tile at once.
 */
export async function groundAsk(connections: GroundConnections, lane: GroundLane, url: string, signal?: AbortSignal, letGoMs?: number, picture = false): Promise<GroundAnswer> {
  const from = Date.now();
  const canWait = lane !== "heights";
  for (let n = 0; ; n++) {
    const left = letGoMs ? letGoMs - (Date.now() - from) : undefined;
    const res = await connections.run(lane, async (): Promise<GroundAnswer> => {
      const given = [signal, left ? AbortSignal.timeout(Math.max(1, left)) : undefined].filter((s): s is AbortSignal => !!s);
      const init: RequestInit = {
        ...(given.length ? { signal: given.length > 1 ? AbortSignal.any(given) : given[0] } : {}),
        ...(canWait ? { headers: { [PENDING_HEADER]: "ok" } } : {}),
      };
      const res = await fetch(url, init);
      const bytes = await res.arrayBuffer();
      // A response with a null body status (204, 304) takes no body.
      const body = res.status === 204 || res.status === 205 || res.status === 304 ? null : bytes;
      return { status: res.status, statusText: res.statusText, headers: [...res.headers], body };
    });
    const header = (name: string) => res.headers.find(([k]) => k.toLowerCase() === name)?.[1];
    if (!(canWait && res.status === 202 && header(PENDING_HEADER))) {
      if (!picture || !res.body || res.status < 200 || res.status >= 300) return res;
      const image = await createImageBitmap(new Blob([res.body], { type: header("content-type") ?? "image/jpeg" }), { imageOrientation: "flipY" });
      return { ...res, body: null, image };
    }
    const retryS = Number(header("retry-after") ?? 1);
    const waitMs = Math.min(PENDING_WAIT_MAX_MS, Math.max(250, 1000 * (Number.isFinite(retryS) ? retryS : 1) * 1.4 ** n));
    if (Date.now() - from + waitMs > (letGoMs ?? PENDING_GIVE_UP_MS)) throw new Error(`${url}: still pending after ${Math.round((Date.now() - from) / 1000)} s`);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, waitMs);
      signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
    });
  }
}

/** What the page posts to the ground worker, and what comes back (the lanes' state rides on every answer). */
export type GroundWorkerAsk = { kind: "protocol"; protocol: string | undefined } | { kind: "ask"; id: number; lane: GroundLane; url: string; letGoMs?: number; picture?: boolean } | { kind: "abort"; id: number };
export type GroundWorkerAnswer = { id: number; lanes: ReturnType<GroundConnections["state"]> } & ({ answer: GroundAnswer } | { error: string; name?: string });

const bundleBase = () => (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;

/**
 * The ground's requests off the page's thread: one worker (dist-apps/3d/ground.js, ./groundWorker.ts) holds the lanes
 * and makes every request, each asked again while it is pending, and posts the answer's bytes. On the page each
 * request's turns (the fetch, its body, the next of its lane) ran between frames: where a frame takes seconds (a loaded
 * computer, a phone), a lane moved one request every few frames, and a view's photos took minutes with every file
 * already in the host's cache (East Peak, 2026-11-24: about one photo each 10 s, frames of 1.7 to 4.8 s). Where the page
 * has no bundle or no Worker (tests), or the worker stops, the same `groundAsk` runs in place.
 */
class GroundOffThread {
  private worker: Worker | null = null;
  private inPlace = false;
  private seq = 0;
  private lanes: ReturnType<GroundConnections["state"]> | null = null;
  private readonly pending = new Map<number, { resolve: (a: GroundAnswer) => void; reject: (e: Error) => void }>();

  /** The lanes' state: the worker's as of its last answer, else the page's own. */
  state(): ReturnType<GroundConnections["state"]> {
    return (!this.inPlace && this.lanes) || groundConnections.state();
  }

  ask(lane: GroundLane, url: string, signal?: AbortSignal, letGoMs?: number, picture = false): Promise<GroundAnswer> {
    if (!this.start()) return groundAsk(groundConnections, lane, url, signal, letGoMs, picture);
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      this.pending.set(id, { resolve, reject });
      signal?.addEventListener("abort", () => (this.worker?.postMessage({ kind: "abort", id } satisfies GroundWorkerAsk), this.pending.delete(id), reject(signal.reason)), { once: true });
      // A worker resolves a path against its own script: the page's address makes it whole first.
      this.worker!.postMessage({ kind: "ask", id, lane, url: new URL(url, globalThis.location?.href).href, ...(letGoMs ? { letGoMs } : {}), ...(picture ? { picture } : {}) } satisfies GroundWorkerAsk);
    });
  }

  /** Whether a worker serves (started on the first ask); false where the requests run in place. */
  private start(): boolean {
    if (this.inPlace) return false;
    if (this.worker) return true;
    const base = bundleBase();
    if (!base || typeof Worker === "undefined") return !(this.inPlace = true);
    const worker = new Worker(`${base}/3d/ground.js`, { type: "module", name: "3d ground" });
    worker.onmessage = ({ data }: MessageEvent<GroundWorkerAnswer>) => {
      this.lanes = data.lanes;
      const p = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (!p) return;
      if ("answer" in data) p.resolve(data.answer);
      else p.reject(Object.assign(new Error(data.error), data.name ? { name: data.name } : {}));
    };
    worker.onerror = (e) => this.stopped(e.message || "the worker stopped");
    worker.onmessageerror = () => this.stopped("an answer could not be read");
    worker.postMessage({ kind: "protocol", protocol: pageProtocol } satisfies GroundWorkerAsk);
    this.worker = worker;
    return true;
  }

  private stopped(why: string): void {
    console.warn("[3d] the ground worker stopped; its requests run on the page:", why);
    this.worker?.terminate();
    this.worker = null;
    this.inPlace = true;
    for (const { reject } of this.pending.values()) reject(new Error(why));
    this.pending.clear();
  }
}
const offThread = new GroundOffThread();

/** How many requests of each lane run now and how many wait, wherever the lanes are held. */
export const groundLanes = (): ReturnType<GroundConnections["state"]> => offThread.state();

/** A ground request (`groundAsk`), made by the ground worker where the page has one: the same status, headers and bytes. */
export async function groundFetch(lane: GroundLane, url: string, signal?: AbortSignal, letGoMs?: number): Promise<Response> {
  const a = await offThread.ask(lane, url, signal, letGoMs);
  return new Response(a.body, { status: a.status, statusText: a.statusText, headers: a.headers });
}

/**
 * A photo as a picture: the request and its decoding where the request is made (the ground worker), so the page's thread
 * takes one turn a photo, not one each for the answer, its body and its decoding. `image` is null for an answer that is
 * no picture (a refusal: its status says which).
 */
export async function groundPhoto(lane: GroundLane, url: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; headers: Headers; image: ImageBitmap | null }> {
  const a = await offThread.ask(lane, url, signal, undefined, true);
  return { ok: a.status >= 200 && a.status < 300, status: a.status, headers: new Headers(a.headers), image: a.image ?? null };
}

/** The door that fetches the ground around a place before a viewer asks for it (geo-core `prefetchAround`). */
export const GROUND_PREFETCH_PATH = "/platform/v1/matrix/ground/prefetch";

/**
 * Ask this page's origin to fetch the orthophotos around these places into its cache (the local host's disk, the
 * platform's R2), so the view that follows finds them there. One small request outside the lanes, not waited on: the
 * door answers 202 and fetches after. A door that does not answer changes nothing.
 */
export function requestGroundPrefetch(at: { latDeg: number; lonDeg: number; heightM: number; headingDeg?: number }[], nowMs = Date.now()): boolean {
  if (!at.length || typeof fetch !== "function") return false;
  // The same places asked again within a round are not asked: the door fills them already, and it takes at most six a
  // minute from one visitor (a fly-to that is asked again until the view answers spent them all, 2026-11-26).
  const key = at.map((p) => `${p.latDeg.toFixed(4)},${p.lonDeg.toFixed(4)},${Math.round(p.heightM / 10)},${Math.round(p.headingDeg ?? -1)}`).join(";");
  if (prefetchAsked.get(key) !== undefined && nowMs - prefetchAsked.get(key)! < PREFETCH_SAME_MS) return false;
  prefetchAsked.set(key, nowMs);
  if (prefetchAsked.size > 64) prefetchAsked.delete(prefetchAsked.keys().next().value!);
  void fetch(GROUND_PREFETCH_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ at }) }).catch(() => undefined);
  return true;
}
/** A prefetch's round at the door (its `PREFETCH_ROUND_MS`): the same places are not asked again sooner. */
const PREFETCH_SAME_MS = 22_000;
const prefetchAsked = new Map<string, number>();
