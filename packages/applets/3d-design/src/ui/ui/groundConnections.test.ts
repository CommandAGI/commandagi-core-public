import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILDINGS_AT_ONCE, FEATURES_IDLE_AT_ONCE, GroundConnections, HEIGHTS_RESERVED, MULTIPLEXED_CONNECTIONS, PENDING_HEADER, TOTAL_CONNECTIONS, groundConnections, groundFetch, pageConnections, pageFetchLimits } from "./groundConnections";

/** A request that settles when the test says so. */
function slow() {
  let done!: () => void;
  const settled = new Promise<void>((r) => (done = r));
  let started = false, finished = false;
  return { task: () => ((started = true), settled), done: () => ((finished = true), done()), get started() { return started; }, get finished() { return finished; } };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("slow photos never hold the connections the elevation tiles need (the ride journey, 2026-11-07)", async () => {
  const pool = new GroundConnections();
  // The orthophotos and their catalogs ask USGS and answer in tens of seconds; the layer asks for far more than six.
  const photos = Array.from({ length: 12 }, slow);
  for (const p of photos) void pool.run("photos", p.task);
  await tick();
  assert.equal(pool.state().running.photos, TOTAL_CONNECTIONS - HEIGHTS_RESERVED, "photos stop short of the reserve");
  // Elevation tiles asked behind them still run, at once, and settle while every photo is still out.
  const heights = Array.from({ length: 10 }, () => {
    const h = slow();
    return { h, answer: pool.run("heights", h.task) };
  });
  await tick();
  assert.equal(heights.filter((x) => x.h.started).length, HEIGHTS_RESERVED);
  for (let round = 0; round < 4; round++) {
    for (const x of heights) x.h.done();
    await tick();
  }
  await Promise.all(heights.map((x) => x.answer));
  assert.equal(pool.state().running.photos, TOTAL_CONNECTIONS - HEIGHTS_RESERVED, "the photos are still waiting on USGS");
  for (const p of photos) p.done();
  await tick();
  await tick();
  assert.deepEqual(pool.state(), { running: { heights: 0, water: 0, photos: 0, buildings: 0, features: 0 }, waiting: 0 });
  // The ground layer asks as many as the share holds: six at a time left ten of its sixteen idle (2026-11-13).
  assert.deepEqual(pageFetchLimits("h3"), { heights: MULTIPLEXED_CONNECTIONS, photos: MULTIPLEXED_CONNECTIONS - HEIGHTS_RESERVED });
  // A photo in flight is mostly waiting, with no connection held: twice the six.
  assert.deepEqual(pageFetchLimits("http/1.1"), { heights: TOTAL_CONNECTIONS + 1, photos: 2 * (TOTAL_CONNECTIONS + 1) });
});

test("a freed connection goes to the elevation tile first, and a lane keeps its order", async () => {
  const pool = new GroundConnections(2, 1);
  const order: string[] = [];
  const hold = slow();
  void pool.run("photos", () => (order.push("photo-1"), hold.task()));
  const h1 = slow();
  void pool.run("heights", () => (order.push("height-1"), h1.task()));
  const waiting = [
    pool.run("photos", async () => void order.push("photo-2")),
    pool.run("heights", async () => void order.push("height-2")),
    pool.run("heights", async () => void order.push("height-3")),
  ];
  await tick();
  assert.deepEqual(order, ["photo-1", "height-1"]);
  h1.done();
  await Promise.all(waiting.slice(1));
  hold.done();
  await waiting[0];
  assert.deepEqual(order, ["photo-1", "height-1", "height-2", "height-3", "photo-2"]);
});

test("with cached tiles the ground is whole first, and the photos follow at their share", async () => {
  // A warm view: the door answers each file from its cache in one round. Every round the test settles what is running.
  const pool = new GroundConnections();
  const running = new Set<() => void>();
  const settledAt = { heights: [] as number[], photos: [] as number[] };
  let round = 0;
  const cached = (lane: "heights" | "photos") => () =>
    new Promise<void>((resolve) => running.add(() => (settledAt[lane].push(round), resolve())));
  const all = [
    ...Array.from({ length: 120 }, () => pool.run("photos", cached("photos"))),
    ...Array.from({ length: 40 }, () => pool.run("heights", cached("heights"))),
  ];
  const busy: number[] = [];
  while (settledAt.heights.length + settledAt.photos.length < all.length && round < 1000) {
    await tick();
    busy.push(running.size);
    const now = [...running];
    running.clear();
    round++;
    for (const settle of now) settle();
  }
  await Promise.all(all);
  // The first round holds three photos (asked first) and the reserve's two heights. Each freed connection then goes to a
  // height, so the other 38 take every connection (8 rounds), and the photos then run at their share, three a round (39
  // rounds): the ground is whole in 9 rounds, and its dress follows. Two connections stand idle in the photo rounds: on a
  // warm view that is a few hundred milliseconds, the price of the reserve a slow photo (USGS, the fallback) cannot take.
  const photoShare = TOTAL_CONNECTIONS - HEIGHTS_RESERVED;
  const heightRounds = 1 + Math.ceil((40 - HEIGHTS_RESERVED) / TOTAL_CONNECTIONS);
  assert.equal(Math.max(...settledAt.heights), heightRounds, `the ground is whole first (connections busy each round: ${busy.join(" ")})`);
  assert.equal(round, heightRounds + Math.ceil((120 - photoShare) / photoShare), "the photos then run at their share");
  assert.ok(busy.every((n) => n <= TOTAL_CONNECTIONS) && busy.slice(heightRounds).every((n, i, a) => n === photoShare || i === a.length - 1));
});

test("a failed request gives its connection back", async () => {
  const pool = new GroundConnections(1, 1);
  await assert.rejects(pool.run("heights", async () => Promise.reject(new Error("HTTP 502"))), /502/);
  assert.equal(await pool.run("heights", async () => "next"), "next");
});

test("water takes the next freed slot of the photos' share, one at a time, and never the heights' reserve or the page's", async () => {
  const pool = new GroundConnections();
  const photos = Array.from({ length: 8 }, slow);
  for (const p of photos) void pool.run("photos", p.task);
  const water = Array.from({ length: 3 }, slow);
  for (const w of water) void pool.run("water", w.task);
  await tick();
  assert.deepEqual(pool.state().running, { heights: 0, water: 0, buildings: 0, features: 0, photos: TOTAL_CONNECTIONS - HEIGHTS_RESERVED });
  photos[0]!.done();
  await tick();
  await tick();
  assert.deepEqual(pool.state().running, { heights: 0, water: 1, buildings: 0, features: 0, photos: TOTAL_CONNECTIONS - HEIGHTS_RESERVED - 1 }, "the freed slot went to the water");
  photos[1]!.done();
  await tick();
  await tick();
  assert.equal(pool.state().running.water, 1, "one water request at a time");
  const h = Array.from({ length: 3 }, slow);
  for (const x of h) void pool.run("heights", x.task);
  await tick();
  assert.equal(pool.state().running.heights, HEIGHTS_RESERVED, "the heights' reserve is free");
  for (const x of [...photos, ...water, ...h]) x.done();
  for (let i = 0; i < 12; i++) await tick();
});

test("slow buildings, trees and lamps never hold the connections a drawn tile's photo needs (Hong Kong at night, 2026-11-07)", async () => {
  const pool = new GroundConnections();
  const features = Array.from({ length: 8 }, slow);
  for (const f of features) void pool.run("features", f.task);
  await tick();
  assert.equal(pool.state().running.features, FEATURES_IDLE_AT_ONCE, "with nothing else waiting, a second feature runs");
  const photos = Array.from({ length: 6 }, slow);
  for (const p of photos) void pool.run("photos", p.task);
  await tick();
  assert.equal(pool.state().running.photos, TOTAL_CONNECTIONS - HEIGHTS_RESERVED - FEATURES_IDLE_AT_ONCE, "the photos take the rest of the slow share");
  // A feature that settles while photos wait gives its connection to a photo, and the next feature waits for one.
  features[0]!.done();
  await tick();
  await tick();
  assert.equal(pool.state().running.features, 1, "while photos wait, features run one at a time");
  assert.equal(photos.filter((p) => p.started).length, 2);
  for (const p of photos.slice(0, 2)) p.done();
  await tick();
  await tick();
  assert.equal(photos.filter((p) => p.started).length, 4, "a freed connection goes to the next photo, not to a waiting feature");
  assert.equal(features.filter((f) => f.started).length, FEATURES_IDLE_AT_ONCE);
  for (const x of [...features, ...photos]) x.done();
  for (let i = 0; i < 12; i++) {
    for (const x of [...features, ...photos]) x.done();
    await tick();
  }
  assert.deepEqual(pool.state(), { running: { heights: 0, water: 0, photos: 0, buildings: 0, features: 0 }, waiting: 0 });
});

test("a building tile asked while photos queue gets the next freed connection (Hong Kong's shore, 2026-11-07)", async () => {
  const pool = new GroundConnections();
  const photos = Array.from({ length: 12 }, slow);
  for (const p of photos) void pool.run("photos", p.task);
  await tick();
  const building = slow();
  void pool.run("features", building.task);
  await tick();
  assert.equal(building.started, false, "the photos hold the slow share");
  photos[0]!.done();
  await tick();
  await tick();
  assert.equal(building.started, true, "the freed connection went to the waiting building tile");
  assert.equal(pool.state().running.photos, TOTAL_CONNECTIONS - HEIGHTS_RESERVED - 1);
  for (let i = 0; i < 16; i++) {
    for (const x of [...photos, building]) x.done();
    await tick();
  }
  assert.deepEqual(pool.state(), { running: { heights: 0, water: 0, photos: 0, buildings: 0, features: 0 }, waiting: 0 });
});

test("queued building tiles keep their connection from one tile to the next while photos queue (the towers' 175 s, 2026-11-07)", async () => {
  const pool = new GroundConnections();
  const photos = Array.from({ length: 20 }, slow);
  for (const p of photos) void pool.run("photos", p.task);
  await tick();
  const buildings = Array.from({ length: 6 }, slow);
  for (const b of buildings) void pool.run("buildings", b.task);
  // Two photos settle: their connections go to the building tiles (their own budget), not to the next photos.
  photos[0]!.done();
  photos[1]!.done();
  await tick();
  await tick();
  assert.equal(pool.state().running.buildings, BUILDINGS_AT_ONCE);
  // A building tile answers (0.1 s at the door) while the photos still run: the next building tile takes its connection.
  for (let k = 0; k < 4; k++) {
    buildings.find((b) => b.started && !b.finished)!.done();
    await tick();
    await tick();
    assert.equal(pool.state().running.buildings, BUILDINGS_AT_ONCE, `building tile ${k + 2} took the freed connection`);
  }
  for (let i = 0; i < 24; i++) {
    for (const x of [...photos, ...buildings]) x.done();
    await tick();
  }
  assert.deepEqual(pool.state(), { running: { heights: 0, water: 0, photos: 0, buildings: 0, features: 0 }, waiting: 0 });
});

test("a hung tree request does not hold the buildings back (the ride journey's timings over Hong Kong, 2026-11-07)", async () => {
  const pool = new GroundConnections();
  const photos = Array.from({ length: 12 }, slow);
  for (const p of photos) void pool.run("photos", p.task);
  const tree = slow(), building = slow();
  void pool.run("features", tree.task);
  void pool.run("buildings", building.task);
  await tick();
  photos[0]!.done();
  photos[1]!.done();
  await tick();
  await tick();
  assert.equal(tree.started && building.started, true, "each standing lane took a freed connection");
  assert.equal(pool.state().running.photos, TOTAL_CONNECTIONS - HEIGHTS_RESERVED - 2);
  for (let i = 0; i < 16; i++) {
    for (const x of [...photos, tree, building]) x.done();
    await tick();
  }
  assert.deepEqual(pool.state().running, { heights: 0, water: 0, photos: 0, buildings: 0, features: 0 });
});

test("a features request that never answers is let go and gives its connection back (Hong Kong, 2026-11-07)", async () => {
  const real = globalThis.fetch;
  // A door that never answers, as the two building and tree requests that held the lane for minutes.
  globalThis.fetch = ((_u: string, init?: RequestInit) =>
    new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
  try {
    const hung = groundFetch("features", "/platform/v1/matrix/ground/trees/16/53551/28604.json", undefined, 50);
    await tick();
    assert.equal(groundConnections.state().running.features, 1);
    await assert.rejects(hung);
    await tick();
    assert.equal(groundConnections.state().running.features, 0, "the lane is free again");
  } finally {
    globalThis.fetch = real;
  }
});

test("a pending file is asked again with no connection held between, and a lane's other files pass meanwhile", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  let left = 2;
  // The door fetches the photo from upstream: 202 twice, then the file. Every slow lane's request says it can wait.
  globalThis.fetch = (async (u: string, init?: RequestInit) => {
    asked.push(`${u} ${new Headers(init?.headers).get(PENDING_HEADER)}`);
    if (u.includes("photo") && left-- > 0) return new Response("{}", { status: 202, headers: { [PENDING_HEADER]: "fetching", "retry-after": "0" } });
    return new Response("bytes", { status: 200 });
  }) as typeof fetch;
  try {
    const photo = groundFetch("photos", "/platform/v1/matrix/ground/eox/16/1/2.jpg?photo");
    await tick();
    await tick();
    assert.equal(groundConnections.state().running.photos, 0, "no connection is held while the door fetches");
    const building = await groundFetch("buildings", "/platform/v1/matrix/ground/buildings/16/1/2.json");
    assert.equal(building.status, 200);
    const got = await photo;
    assert.equal(got.status, 200);
    assert.equal(await got.text(), "bytes");
    assert.equal(asked.filter((a) => a.includes("photo")).length, 3);
    assert.ok(asked.every((a) => a.endsWith(" ok")), asked.join("\n"));
    // The elevation's door answers at once: it is never asked to wait.
    await groundFetch("heights", "/platform/v1/matrix/terrain/terrarium/12/1/2.png");
    assert.ok(asked.at(-1)!.endsWith(" null"));
  } finally {
    globalThis.fetch = real;
  }
});

test("a file still pending when its time is up is given up", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 202, headers: { [PENDING_HEADER]: "fetching", "retry-after": "1" } })) as typeof fetch;
  try {
    await assert.rejects(groundFetch("features", "/platform/v1/matrix/ground/trees/16/1/2.json", undefined, 500), /still pending/);
    assert.equal(groundConnections.state().running.features, 0);
  } finally {
    globalThis.fetch = real;
  }
});

test("over HTTP/2 the page's share is wider, and its building tiles run several at once while photos queue", async () => {
  const pool = pageConnections("h2");
  const photos = Array.from({ length: 40 }, slow);
  for (const p of photos) void pool.run("photos", p.task);
  await tick();
  assert.equal(pool.state().running.photos, MULTIPLEXED_CONNECTIONS - HEIGHTS_RESERVED);
  const buildings = Array.from({ length: 12 }, slow);
  for (const b of buildings) void pool.run("buildings", b.task);
  for (const p of photos.slice(0, 8)) p.done();
  await tick();
  await tick();
  assert.equal(pool.state().running.buildings, 3 * BUILDINGS_AT_ONCE);
  for (let i = 0; i < 30; i++) {
    for (const x of [...photos, ...buildings]) x.done();
    await tick();
  }
  assert.deepEqual(pool.state(), { running: { heights: 0, water: 0, photos: 0, buildings: 0, features: 0 }, waiting: 0 });
});

test("a view with more building and tree tiles than can ever run keeps one connection for the photos and one for the trees (the Presidio from a local host, 2026-11-24: 12 of 223 tiles in their photo after 7 minutes)", async () => {
  const pool = new GroundConnections();
  // 423 building tiles in view and the trees behind them: both standing lanes have tiles waiting for the whole view.
  const standing = [...Array.from({ length: 40 }, () => ({ lane: "buildings" as const, s: slow() })), ...Array.from({ length: 12 }, () => ({ lane: "features" as const, s: slow() }))];
  for (const x of standing) void pool.run(x.lane, x.s.task);
  const photos = Array.from({ length: 6 }, slow);
  for (const p of photos) void pool.run("photos", p.task);
  await tick();
  // The standing lanes were asked first and hold the slow share; the first connection one gives back is a photo's.
  assert.equal(pool.state().running.photos, 0);
  standing.find((x) => x.s.started)!.s.done();
  await tick();
  // Each standing request settles and the next takes its place, round after round: the photos still come, one at a time.
  for (let round = 0; round < 6; round++) {
    assert.equal(pool.state().running.photos, 1, `round ${round}: one photo runs while the standing lanes queue`);
    assert.ok(pool.state().running.buildings + pool.state().running.features + pool.state().running.photos <= TOTAL_CONNECTIONS - HEIGHTS_RESERVED, "the slow share is not passed");
    // The buildings were asked first and held the whole share; from the next round each waiting lane has one of the three.
    if (round > 0) assert.deepEqual([pool.state().running.buildings, pool.state().running.features], [1, 1], `round ${round}: the buildings and the trees`);
    for (const x of standing) if (x.s.started && !x.s.finished) x.s.done();
    photos.find((p) => p.started && !p.finished)?.done();
    await tick();
  }
  assert.equal(photos.filter((p) => p.finished).length, 6);
});
