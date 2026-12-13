// A building's façade from its tags: what the viewer draws on a wall no photo saw, and where each part came from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FAMILIES, REGION_LOW, REGION_ROOF, defaultRoof, facadeRegion, LIGHT_WELL, NO_WEAR, PARAPET_M, PODIUM, SHOPFRONT, SIGNS, SURVEY, WEIGHTS, facadeStyle, glassShare, parapet, plantFootprint, roofColour, roofPlant, srgbToLinear, tagColour, towersOnPodiums, type FacadeFamily } from "./facade-style.js";
import { osmBuildings, partFromTags, startYear, structures } from "./buildings.js";
import { WINDOW_RULES } from "./night-lights.js";

const part = (tags: Record<string, string>, id = "way/1") => partFromTags(id, [[22.28, 114.18], [22.28, 114.181], [22.281, 114.181]], [], tags);

test("a tag is never overridden: a 200 m office tagged brick is brick with punched windows, and its colour is the tag's", () => {
  const s = facadeStyle(part({ building: "office", height: "200", "building:material": "brick", "building:colour": "#c0a080" }));
  assert.equal(s.kind, "punched");
  assert.equal(s.provenance.wall, "observed");
  assert.deepEqual(s.wall, tagColour("#c0a080"));
  // No family's tint, tone or band touches a tagged wall: not one of many ids of the same tags.
  for (let i = 0; i < 50; i++) {
    const t = facadeStyle(part({ building: "apartments", height: "90", start_date: "1972", "building:colour": "#c0a080" }, `way/${i}`));
    assert.deepEqual(t.wall, tagColour("#c0a080"));
    assert.equal(t.band, null);
    assert.equal(t.family, null);
    const m = facadeStyle(part({ building: "office", height: "30", "building:material": "concrete" }, `way/${i}`));
    assert.deepEqual(m.wall, [0.36, 0.35, 0.33]);
    assert.equal(m.band, null);
  }
  // The tag's sRGB is drawn as linear light: #c0 is 0.527 linear, not 0.75.
  assert.ok(Math.abs(s.wall[0] - 0.527) < 0.002);
});

test("glass is a curtain wall whatever its use; an untagged tall office is one too, and says it is synthetic", () => {
  const glass = facadeStyle(part({ building: "yes", "building:levels": "4", "building:material": "glass" }));
  assert.equal(glass.kind, "curtain");
  assert.equal(glass.provenance.windows, "observed");
  const tower = facadeStyle(part({ building: "office", height: "120" }));
  assert.equal(tower.kind, "curtain");
  assert.equal(tower.provenance.windows, "synthetic");
  assert.equal(tower.provenance.wall, "synthetic");
  assert.ok(tower.family?.startsWith("curtain-"));
  assert.match(tower.provenance.rule, new RegExp(`${tower.family} .*a curtain wall of no stated age`));
  // Below the rule's height, or a home of any height: punched windows.
  assert.equal(facadeStyle(part({ building: "office", height: "30" })).kind, "punched");
  assert.equal(facadeStyle(part({ building: "apartments", height: "150" })).kind, "punched");
});

test("storeys: the levels tag sets the grid's rows (derived), held to 2.6–6 m; else the use's (synthetic)", () => {
  const s = facadeStyle(part({ building: "apartments", height: "120", "building:levels": "40" }));
  assert.equal(s.storeyM, 3);
  assert.equal(s.provenance.storeys, "derived");
  assert.equal(facadeStyle(part({ building: "yes", height: "100", "building:levels": "5" })).storeyM, 6);
  const none = facadeStyle(part({ building: "retail" }));
  assert.equal(none.storeyM, 3.8);
  assert.equal(none.provenance.storeys, "synthetic");
});

test("a punched wall has the night rule's share of glass, so a wall seen from far has one mean by day and night; a garage has none", () => {
  assert.ok(Math.abs(glassShare(facadeStyle(part({ building: "apartments" }))) - WINDOW_RULES.home.windowToWall) < 1e-9);
  assert.ok(Math.abs(glassShare(facadeStyle(part({ building: "office" }))) - WINDOW_RULES.work.windowToWall) < 1e-9);
  const garage = facadeStyle(part({ building: "garage" }));
  assert.equal(garage.kind, "blank");
  assert.equal(glassShare(garage), 0);
});

test("colour tags: hex, short hex and the common names read; anything else is no colour", () => {
  assert.deepEqual(tagColour("#fff"), [1, 1, 1]);
  assert.ok(tagColour("Light Grey"));
  assert.equal(tagColour("rgb(1,2,3)"), null);
  assert.equal(tagColour("sort of blue"), null);
  // An unreadable colour falls back to the material's albedo, and the wall is still observed through it.
  const s = facadeStyle(part({ building: "yes", "building:colour": "sort of blue", "building:material": "concrete" }));
  assert.equal(s.provenance.wall, "observed");
  assert.match(s.provenance.rule, /concrete/);
});

const towers = (n: number, tags: Record<string, string>) => Array.from({ length: n }, (_, i) => facadeStyle(part(tags, `way/${1000 + i * 7}`)));
const tally = (styles: Array<{ family: FacadeFamily | null }>) => {
  const out: Partial<Record<FacadeFamily, number>> = {};
  for (const s of styles) out[s.family!] = (out[s.family!] ?? 0) + 1;
  return out;
};
const share = (t: Partial<Record<FacadeFamily, number>>, prefix: string, n: number) =>
  Object.entries(t).filter(([f]) => f.startsWith(prefix)).reduce((a, [, x]) => a + x!, 0) / n;

test("a wall of no tag wears a family chosen by type, height and age: glass on offices, tile on towers of homes, stained concrete and paint on old ones", () => {
  const n = 400;
  const offices = tally(towers(n, { building: "office", height: "150" }));
  assert.equal(share(offices, "curtain-", n), 1);
  const newHomes = tally(towers(n, { building: "apartments", height: "120", start_date: "2008" }));
  assert.ok(share(newHomes, "tile-", n) > 0.65, JSON.stringify(newHomes));
  const oldHomes = tally(towers(n, { building: "residential", height: "45", start_date: "1968" }));
  const oldCrude = ((oldHomes["concrete-stained"] ?? 0) + (oldHomes["paint-pastel"] ?? 0)) / n;
  assert.ok(oldCrude > 0.45 && share(oldHomes, "tile-", n) < 0.5, JSON.stringify(oldHomes));
  // A tower of the 1980s is more often silver or bronze reflective glass than one of this century.
  const reflective = (y: string) => {
    const t = tally(towers(n, { building: "commercial", height: "100", start_date: y }));
    return ((t["curtain-silver"] ?? 0) + (t["curtain-bronze"] ?? 0)) / n;
  };
  assert.ok(reflective("1986") > reflective("2012") + 0.25);
  // A low home is paint or render more than tile; a warehouse concrete or paint; a garage never tile or glass.
  const low = tally(towers(n, { building: "house" }));
  assert.ok(((low["paint-pastel"] ?? 0) + (low.render ?? 0)) / n > 0.4);
  const ware = tally(towers(n, { building: "warehouse", height: "20" }));
  assert.equal(share(ware, "curtain-", n), 0);
  assert.ok(share(ware, "concrete-", n) > 0.5);
  const garage = towers(50, { building: "garage" });
  assert.ok(garage.every((s) => !s.family!.startsWith("tile-") && !s.family!.startsWith("curtain-") && s.band === null));
});

test("one building always looks the same, and its neighbours differ", () => {
  const tags = { building: "apartments", height: "100" };
  assert.deepEqual(facadeStyle(part(tags, "way/4242")), facadeStyle(part(tags, "way/4242")));
  const street = towers(12, tags);
  assert.ok(new Set(street.map((s) => s.wall.join())).size >= 10);
  assert.ok(new Set(street.map((s) => s.family)).size >= 3);
});

test("variety: across many untagged towers the walls' albedos spread over the families, not one colour", () => {
  const mixed = [
    ...towers(150, { building: "apartments", height: "110" }),
    ...towers(100, { building: "yes", height: "60" }),
    ...towers(60, { building: "office", height: "140" }),
    ...towers(40, { building: "residential", height: "35", start_date: "1965" }),
  ];
  const families = tally(mixed);
  assert.ok(Object.keys(families).length >= 10, JSON.stringify(families));
  assert.ok(Math.max(...Object.values(families).map((x) => x!)) / mixed.length < 0.3, JSON.stringify(families));
  // The wall a ride sees from far: the wall (with its bands' mean) less its glass, and the glass (luminance, Rec. 709).
  const lum = (c: number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  const far = mixed
    .map((s) => {
      const k = glassShare(s);
      const bandMean = s.band ? (s.band.everyBays - 1 + s.band.factor) / s.band.everyBays : 1;
      return lum(s.wall) * bandMean * (1 - k) + lum(s.glass) * 1.4 * k;
    })
    .sort((x, y) => x - y);
  const q = (f: number) => far[Math.floor(f * (far.length - 1))]!;
  assert.ok(q(0.9) / q(0.1) > 2, `10th ${q(0.1).toFixed(3)}, 90th ${q(0.9).toFixed(3)}`);
  // Colour too: warm tiles and paints beside grey and blue-green glass.
  const hue = mixed.map((s) => (s.wall[0] - s.wall[2]) / Math.max(1e-6, lum(s.wall)));
  assert.ok(Math.max(...hue) > 0.4 && Math.min(...hue) < -0.1);
  // A band on a share of the tiled and painted towers, and never on a curtain wall.
  const banded = mixed.filter((s) => s.band);
  assert.ok(banded.length > 50 && banded.every((s) => s.kind !== "curtain" && s.band!.everyBays >= 3 && s.band!.factor < 1));
});

test("every made-up finish is synthetic, plausible as a broadband albedo, and names its family and why", () => {
  for (const [name, f] of Object.entries(FAMILIES)) {
    for (const t of f.tints) assert.ok(t.every((v) => v >= 0.1 && v <= 0.65), `${name} ${t}`);
    if (f.glass) assert.ok(f.glass.every((v) => v > 0.03 && v < 0.2), `${name} glass`);
  }
  for (const s of towers(100, { building: "apartments", height: "80", "building:start_date": "1991" })) {
    assert.equal(s.provenance.wall, "synthetic");
    assert.ok(s.provenance.rule.includes(`no colour or material: ${s.family} (`), s.provenance.rule);
    assert.ok(s.provenance.rule.includes("by the id's hash, for building=apartments, a tower 80 m tall, built 1991"), s.provenance.rule);
  }
  // A tagged glass tower keeps its observed curtain wall and mullions; only its glass's tint is made up, and says so.
  const glass = facadeStyle(part({ building: "office", height: "200", "building:material": "glass" }));
  assert.equal(glass.provenance.wall, "observed");
  assert.equal(glass.provenance.glass, "synthetic");
  assert.ok(glass.family?.startsWith("curtain-"));
  // Its colour tagged too: the glass is that colour's (derived), and no family is drawn.
  const blue = facadeStyle(part({ building: "office", height: "200", "building:material": "glass", "building:colour": "blue" }));
  assert.equal(blue.family, null);
  assert.equal(blue.provenance.glass, "derived");
  assert.ok(blue.glass[2] > blue.glass[0]);
});

test("a building's age reads from start_date, building:start_date or construction_date in OSM's date forms", () => {
  assert.equal(startYear({ start_date: "1985-06-01" }), 1985);
  assert.equal(startYear({ start_date: "~1972" }), 1972);
  assert.equal(startYear({ start_date: "1960s" }), 1960);
  assert.equal(startYear({ "building:start_date": "before 1990" }), 1990);
  assert.equal(startYear({ construction_date: "2003" }), 2003);
  assert.equal(startYear({ start_date: "C19" }), null);
  assert.equal(part({ building: "yes", start_date: "1979" }).startYear, 1979);
  assert.equal(part({ building: "yes" }).startYear, undefined);
});

test("a wall of no tag weathers by its family, age and height, a tower of homes has balconies, a curtain wall's panes vary; a tagged wall wears none of it", () => {
  const mean = (tags: Record<string, string>, f: (s: ReturnType<typeof facadeStyle>) => number) => {
    let sum = 0;
    for (let i = 0; i < 200; i++) sum += f(facadeStyle(part(tags, `way/${i}`)));
    return sum / 200;
  };
  // Over many ids, so each family's share is in the mean: an old tower streaks more than a new one.
  const old = mean({ building: "apartments", height: "90", start_date: "1968" }, (s) => s.wear.streaks);
  const recent = mean({ building: "apartments", height: "90", start_date: "2015" }, (s) => s.wear.streaks);
  assert.ok(old > 1.5 * recent, `old ${old}, new ${recent}`);
  const home = facadeStyle(part({ building: "apartments", height: "90" }));
  assert.ok(home.wear.balcony >= 0.2 && home.wear.balcony <= 0.35, `a tower of homes' balconies: ${home.wear.balcony}`);
  assert.equal(home.wear.panel, 0);
  assert.match(home.provenance.rule, /weathered by eye: streaks .*balconies and air-conditioners/);
  const office = facadeStyle(part({ building: "office", height: "120" }));
  assert.deepEqual([office.wear.balcony, office.wear.panel], [0, 1]);
  assert.ok(office.wear.streaks < 0.1, "glass hardly streaks");
  assert.equal(facadeStyle(part({ building: "office", height: "30" })).wear.balcony, 0, "a workplace has no balconies");
  // A tag wins: neither a tagged colour nor a tagged material weathers, bands or hangs balconies.
  for (const tags of [{ "building:colour": "#c0a080" }, { "building:material": "concrete" }, { "building:material": "glass" }] as Record<string, string>[])
    for (let i = 0; i < 20; i++) assert.equal(facadeStyle(part({ building: "apartments", height: "90", start_date: "1968", ...tags }, `way/${i}`)).wear, NO_WEAR);
  for (let i = 0; i < 50; i++) {
    const w = facadeStyle(part({ building: "apartments", height: String(10 + i * 4) }, `way/${i}`)).wear;
    assert.ok([w.streaks, w.storeyTone, w.balcony, w.panel].every((v) => v >= 0 && v <= 1), JSON.stringify(w));
  }
});

test("a plant room stands on a tall flat roof whose top nothing measured, and on no other", () => {
  const tower = part({ building: "apartments", height: "90" });
  const plant = roofPlant(tower);
  assert.ok(plant && plant.heightM >= 3.5 && plant.heightM <= 5.5 && plant.scale >= 0.35 && plant.scale <= 0.5, JSON.stringify(plant));
  assert.match(plant!.rule, /plant room .*by eye/);
  assert.equal(roofPlant(part({ building: "apartments", height: "12" })), null, "under 20 m");
  assert.equal(roofPlant(part({ building: "apartments", height: "90", "roof:shape": "gabled" })), null, "a tagged roof");
  assert.equal(roofPlant(part({ building: "garage", height: "30" })), null, "a building of no windows");
  assert.equal(roofPlant({ ...tower, provenance: { ...tower.provenance, heightRule: "LiDAR returns over the footprint" } }), null, "a measured top");
  // Its footprint: the roof's about its centre, inside it; none on a roof too small or where it would leave the roof.
  const square: Array<[number, number]> = [[0, 0], [20, 0], [20, 20], [0, 20]];
  assert.deepEqual(plantFootprint(square, 0.5), [[5, 5], [15, 5], [15, 15], [5, 15]]);
  assert.equal(plantFootprint([[0, 0], [5, 0], [5, 5], [0, 5]], 0.4), null, "4 m² is too small");
  const ell: Array<[number, number]> = [[0, 0], [40, 0], [40, 4], [4, 4], [4, 40], [0, 40]];
  assert.equal(plantFootprint(ell, 0.5), null, "an L's centre is outside it");
});

test("most untagged towers of homes have a light well, a dark slot at the middle of each wide face; no workplace, low home or tagged wall has one", () => {
  let wells = 0;
  for (let i = 0; i < 200; i++) {
    const s = facadeStyle(part({ building: "apartments", height: "90" }, `way/${i}`));
    if (!s.well) continue;
    wells++;
    assert.ok(s.well.width >= LIGHT_WELL.width[0] && s.well.width <= LIGHT_WELL.width[1], JSON.stringify(s.well));
    assert.ok(s.well.factor >= LIGHT_WELL.factor[0] && s.well.factor <= LIGHT_WELL.factor[1], JSON.stringify(s.well));
    assert.match(s.provenance.rule, /a light well/);
  }
  assert.ok(Math.abs(wells / 200 - LIGHT_WELL.share) < 0.1, `${wells} of 200`);
  for (let i = 0; i < 50; i++)
    for (const tags of [{ building: "office", height: "30" }, { building: "apartments", height: "15" }, { building: "apartments", height: "90", "building:colour": "#c0a080" }] as Record<string, string>[])
      assert.equal(facadeStyle(part(tags, `way/${i}`)).well, null);
});

test("an untagged tower that stands on the ground has a podium of its own family at its foot; a tower on a mapped podium, a low building and a tagged wall have none", () => {
  let podiums = 0;
  for (let i = 0; i < 200; i++) {
    const s = facadeStyle(part({ building: "apartments", height: "90" }, `way/${i}`));
    if (!s.podium) continue;
    podiums++;
    assert.ok(s.podium.topM >= PODIUM.storeys[0] * PODIUM.storeyM && s.podium.topM <= 30, JSON.stringify(s.podium));
    assert.ok(s.podium.wall.every((v) => v > 0.05 && v < 0.4), `a podium is darker than its tower's tile: ${s.podium.wall}`);
    assert.match(s.provenance.rule, /a podium [\d.]+ m high .* by eye/);
  }
  assert.ok(Math.abs(podiums / 200 - PODIUM.share.punched) < 0.1, `${podiums} of 200`);
  // A curtain wall of no tag stands on one as often as the survey found; one tagged glass does not (its wall is a tag).
  let curtain = 0;
  for (let i = 0; i < 200; i++) if (facadeStyle(part({ building: "office", height: "120" }, `way/${i}`)).podium) curtain++;
  assert.ok(Math.abs(curtain / 200 - PODIUM.share.curtain) < 0.1, `${curtain} of 200`);
  // At most a third of the wall.
  for (let i = 0; i < 50; i++) assert.ok((facadeStyle(part({ building: "apartments", height: "30" }, `way/${i}`)).podium?.topM ?? 0) <= 10);
  for (let i = 0; i < 50; i++)
    for (const tags of [{ building: "apartments", height: "90", min_height: "20" }, { building: "apartments", height: "15" }, { building: "office", height: "120", "building:material": "glass" }, { building: "apartments", height: "90", "building:colour": "#c0a080" }] as Record<string, string>[])
      assert.equal(facadeStyle(part(tags, `way/${i}`)).podium, null, JSON.stringify(tags));
});

test("a parapet stands on a flat roof 8 m or higher whose top nothing measured, and on no other", () => {
  const tower = part({ building: "apartments", height: "90" });
  assert.equal(parapet(tower)?.heightM, PARAPET_M);
  assert.match(parapet(tower)!.rule, /synthetic/);
  assert.equal(parapet(part({ building: "house", height: "6" })), null, "under 8 m");
  assert.equal(parapet(part({ building: "apartments", height: "90", "roof:shape": "hipped" })), null, "a tagged roof");
  assert.equal(parapet(part({ building: "garage", height: "12" })), null, "no windows");
  assert.equal(parapet({ ...tower, provenance: { ...tower.provenance, heightRule: "LiDAR returns over the footprint" } }), null, "a measured top");
});

test("a roof under a deck is linear like every wall: its tagged colour through the sRGB curve, else a weathered grey", () => {
  assert.deepEqual(roofColour({ roofColour: "#c0a080" }), tagColour("#c0a080"));
  assert.deepEqual(roofColour({ roofColour: null }), [0.52, 0.5, 0.47].map(srgbToLinear));
});

test("the weights of a building of no stated age are the survey's counts, read from its record; every family it names is drawn", () => {
  const [head, ...lines] = readFileSync(new URL(`./${SURVEY.file}`, import.meta.url), "utf8").trim().split("\n");
  // RFC 4180 fields: quoted where they hold a comma.
  const fields = (line: string) => [...line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map((m) => m[1]!.replace(/^"|"$/g, "").replace(/""/g, '"'));
  const cols = fields(head!);
  const rows = lines.map((l) => Object.fromEntries(fields(l).map((v, i) => [cols[i], v])) as Record<string, string>);
  assert.equal(rows.length, 208);
  for (const r of rows) assert.match(r.licence!, /^CC BY(-SA)? [\d.]+$/, `${r.photo_file}: an open licence`);
  const counts = (cls: string) => {
    const c: Record<string, number> = {};
    for (const r of rows) if (r.class === cls) c[r.family!] = (c[r.family!] ?? 0) + 1;
    return c;
  };
  const leftOut: Record<string, Array<[string, number]>> = { curtain: [], tower: [["tile-blue", 1], ["tile-brown", 1]], work: [["stone-cladding", 2]] };
  for (const cls of ["curtain", "tower", "work"] as const) {
    const c = counts(cls);
    for (const [family, n] of SURVEY[cls]) assert.equal(n, c[family], `${cls} ${family}`);
    // What a row leaves out is what the comment names: stone on 2 workplaces, one brown and one blue tower.
    const rowFamilies = new Set<string>(SURVEY[cls].map(([f]) => f));
    assert.deepEqual(Object.entries(c).filter(([f]) => !rowFamilies.has(f)).sort(), leftOut[cls]);
  }
  assert.equal(WEIGHTS.curtain.unknown, SURVEY.curtain);
  assert.equal(WEIGHTS.tower.unknown, SURVEY.tower);
  const glassHomes = rows.filter((r) => r.class === "curtain" && /residential/.test(r.building!)).length;
  assert.deepEqual(SURVEY.glassHomes, { homes: glassHomes, of: glassHomes + rows.filter((r) => r.class === "tower").length });
  // Drawn: over many untagged towers of homes, about as many are glass as the survey found.
  const towers = Array.from({ length: 2000 }, (_, i) => facadeStyle(part({ building: "apartments", height: "90" }, `way/${i}`)));
  const glass = towers.filter((s) => s.kind === "curtain");
  assert.ok(Math.abs(glass.length / 2000 - glassHomes / SURVEY.glassHomes.of) < 0.02, `${glass.length} of 2000`);
  // A glass tower of homes keeps a home's storey, and an old one is never glass.
  assert.ok(glass.every((s) => s.storeyM === 3));
  for (let i = 0; i < 400; i++) assert.equal(facadeStyle(part({ building: "apartments", height: "90", start_date: "1970" }, `way/${i}`)).kind, "punched");
});

test("a podium's shopfronts are its ground storeys: under a tower's base part, on a shop, and on the made-up podium; a tower's own walls have none", () => {
  const stepped = osmBuildings(JSON.parse(readFileSync(new URL("./fixtures/stepped-tower-osm.json", import.meta.url), "utf8")));
  const bases = towersOnPodiums(stepped);
  assert.deepEqual([...bases.entries()], [["way/102", { id: "way/103", minHeightM: 12, minLevel: 4 }]], "the tower part stands on the podium part, the setback top on the tower (no podium)");
  const byId = new Map(stepped.map((p) => [p.id, p]));
  const pod = facadeStyle(byId.get("way/102")!, { tower: bases.get("way/102") }).shopfront!;
  // 4 levels over 12 m: storeys of 3 m; a podium of 3 storeys or more has shops on G/F and 1/F.
  assert.deepEqual([pod.storeys, pod.storeyM, pod.topM, pod.provenance.shop, pod.provenance.storeys], [2, 3, 6, "derived", "derived"]);
  assert.match(pod.provenance.rule, /^a podium \(way\/103 stands on it from 12 m\): shopfronts over its lowest 2 of 4 storeys \(4 storeys over 12 m\)/);
  assert.ok(pod.unitM >= SHOPFRONT.unitM[0] && pod.unitM <= SHOPFRONT.unitM[1] && pod.mullionM >= SHOPFRONT.mullionM[0] && pod.mullionM <= SHOPFRONT.mullionM[1]);
  for (const id of ["way/103", "way/104"]) assert.equal(facadeStyle(byId.get(id)!, { tower: bases.get(id) }).shopfront, null, `${id} is a tower's wall`);
  // A part tagged shop: its ground storey, observed that it is a shop; a garage of no shop has none.
  const shop = facadeStyle(part({ building: "retail", "building:levels": "2", height: "9", shop: "convenience" })).shopfront!;
  assert.deepEqual([shop.storeys, shop.storeyM, shop.topM, shop.provenance.shop], [1, 4.5, 4.5, "observed"]);
  assert.equal(facadeStyle(part({ building: "garage" })).shopfront, null);
  // The made-up podium at an untagged tower's foot: its ground storey, synthetic, inside the podium.
  let made = 0;
  for (let i = 0; i < 100; i++) {
    const s = facadeStyle(part({ building: "apartments", height: "90" }, `way/${i}`));
    assert.equal(!!s.shopfront, !!s.podium, "a made-up podium and its shopfront come together");
    if (!s.shopfront) continue;
    made++;
    assert.equal(s.shopfront.provenance.shop, "synthetic");
    assert.ok(s.shopfront.topM <= s.podium!.topM && s.shopfront.storeys >= 1 && s.shopfront.storeys <= 2, JSON.stringify(s.shopfront));
  }
  assert.ok(made > 40, `${made} of 100`);
  // A tagged tower of no parts is as it was: no podium and no shopfront.
  const tagged = facadeStyle(part({ building: "apartments", "building:levels": "40", "building:colour": "#c0a080" }));
  assert.equal(tagged.podium, null);
  assert.equal(tagged.shopfront, null);
  // The signs' colours are the catalogue's, weighted by its counts, and their albedos in 0-0.75.
  assert.deepEqual(SIGNS.colours.map(([c, n]) => [c, n]), [["red", 8], ["green", 5], ["yellow", 4], ["white", 4], ["blue", 3], ["purple", 2]]);
  assert.ok(SIGNS.colours.every(([, , c]) => c.every((v) => v >= 0 && v <= 0.75)));
});

test("a low home takes the finishes and the roof of where it stands; a tower, a workplace, a tagged roof and a home elsewhere keep theirs", () => {
  assert.equal(facadeRegion(37.906, -122.545), "north-america");
  assert.equal(facadeRegion(45.995, 7.756), "alps");
  assert.equal(facadeRegion(48.85, 2.35), "europe");
  assert.equal(facadeRegion(36.74, 139.625), "japan");
  assert.equal(facadeRegion(22.28, 114.16), "elsewhere");
  // A 12 × 9 m house at each place: 300 of them by id.
  const house = (lat: number, lon: number, i: number, tags: Record<string, string> = { building: "house" }) => {
    const k = Math.cos((lat * Math.PI) / 180) * 111_320;
    const outline = ([[0, 0], [12, 0], [12, 9], [0, 9]] as const).map(([x, y]) => [lat + y / 110_540, lon + x / k] as [number, number]);
    return partFromTags(`way/${i}`, outline, [], tags);
  };
  const families = (lat: number, lon: number) => new Set(Array.from({ length: 300 }, (_, i) => facadeStyle(house(lat, lon, i)).family));
  assert.deepEqual([...families(37.906, -122.545)].sort(), ["brick-red", "shingle-wood", "siding-painted", "stucco-warm"]);
  assert.deepEqual([...families(45.995, 7.756)].sort(), ["chalet-timber", "plaster-white", "render"]);
  assert.ok(!families(22.28, 114.16).has("siding-painted"));
  // No slab balconies on a house; the rule says where the finish is from.
  const mill = facadeStyle(house(37.906, -122.545, 1));
  assert.equal(mill.wear.balcony, 0);
  assert.match(mill.provenance.rule, /a low home's finish in north-america/);
  // A tower of homes and a workplace in Mill Valley keep the families of every tower and workplace.
  assert.match(facadeStyle(house(37.906, -122.545, 1, { building: "apartments", height: "60" })).provenance.rule, /a tower 60 m tall/);
  assert.equal(Object.keys(REGION_LOW).length, 4);
  assert.match(facadeStyle(house(37.906, -122.545, 1, { building: "office" })).provenance.rule, /a workplace/);

  // The roof: a gable or a hip of the region's pitch over half the short side, on top of the walls, and synthetic.
  const shapes = { gabled: 0, hipped: 0 };
  for (let i = 0; i < 300; i++) {
    const p = defaultRoof(house(37.906, -122.545, i));
    shapes[p.roofShape as "gabled" | "hipped"]++;
    assert.ok(Math.abs(p.roofHeightM - REGION_ROOF["north-america"].pitch * 4.5) < 0.05, `rise ${p.roofHeightM}`);
    assert.equal(p.wallHeightM, 6);
    assert.equal(p.provenance.roof, "synthetic");
    assert.match(p.provenance.roofRule ?? "", /a home's in north-america \(by eye\)/);
  }
  assert.ok(shapes.gabled > 150 && shapes.hipped > 60, JSON.stringify(shapes));
  // Kept as they are: a tagged roof, a fitted one, a workplace, a tall block, a wide hall, and any home where homes' roofs are not known.
  const same = (p: ReturnType<typeof house>) => assert.equal(defaultRoof(p), p);
  same(house(37.906, -122.545, 1, { building: "house", "roof:shape": "flat" }));
  same({ ...house(37.906, -122.545, 1), provenance: { ...house(37.906, -122.545, 1).provenance, roof: "derived" } });
  same(house(37.906, -122.545, 1, { building: "retail" }));
  same(house(37.906, -122.545, 1, { building: "apartments", "building:levels": "8" }));
  same(house(22.28, 114.16, 1));
});

test("a structure has no windows: a bridge's support, a tower's member and a part whose use is a tower; a tower's envelope round its members is not drawn", () => {
  // The Bay Bridge's tower as OSM maps it (way/432712477: building=tower, bridge:support=pylon, 160 m).
  const pylon = facadeStyle(part({ building: "tower", "bridge:support": "pylon", height: "160" }));
  assert.equal(pylon.kind, "blank");
  assert.equal(glassShare(pylon), 0);
  assert.equal(pylon.podium, null);
  assert.match(pylon.provenance.rule, /a structure \(bridge:support=pylon\): no windows/);
  assert.equal(facadeStyle(part({ building: "tower", height: "90" })).kind, "blank");
  // Sutro Tower's members: building:part=yes of steel in the tower's colours; as members they are blank, in their own colour.
  const member = part({ "building:part": "yes", "building:material": "steel", "building:colour": "#bf4e3b", min_height: "52", height: "78" });
  assert.equal(facadeStyle(member).kind, "punched");
  const drawn = facadeStyle(member, { structure: true });
  assert.equal(drawn.kind, "blank");
  assert.deepEqual(drawn.wall, tagColour("#bf4e3b"));
  // Its relation's outline (building=tower, 298 m) round the members is an envelope; a tower with nothing mapped inside is not.
  const sq = (x: number, y: number, w: number): Array<[number, number]> => [[37.755 + y, -122.4528 + x], [37.755 + y, -122.4528 + x + w], [37.755 + y + w, -122.4528 + x + w], [37.755 + y + w, -122.4528 + x]];
  const envelope = partFromTags("relation/3829019", sq(0, 0, 0.001), [], { building: "tower", height: "298" });
  const leg = partFromTags("way/1350853013", sq(0.0001, 0.0001, 0.0002), [], { "building:part": "yes", min_height: "52", height: "78" });
  const lone = partFromTags("way/9", sq(0.01, 0.01, 0.001), [], { building: "tower", height: "60" });
  const s3 = structures([envelope, leg, lone]);
  assert.deepEqual([[...s3.envelopes], [...s3.members]], [["relation/3829019"], ["way/1350853013"]]);
  // A bridge's deck over a pier, and a pylon round a smaller part, are solids: never envelopes.
  const deck = { ...partFromTags("bridge/way/1/0", sq(0, 0, 0.001), [], { building: "bridge", height: "2" }), deck: { kind: "band" as const, widthM: 14, widthRule: "" } };
  const pylon2 = partFromTags("way/432712477", sq(0, 0, 0.001), [], { building: "tower", "bridge:support": "pylon", height: "160" });
  assert.equal(structures([deck, pylon2, leg]).envelopes.size, 0);
});
