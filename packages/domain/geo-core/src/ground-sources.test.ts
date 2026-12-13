// The photoreal ground's sources: a tile names the same ground in every source, the door's paths round-trip and
// refuse what a source does not publish, the daily budget holds each source to its limit, and a real 3DEP answer
// (LZW float TIFF, East Peak of Mt Tamalpais, fetched 2026-11-02) decodes to the mountain's heights.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEP3_FROM_ZOOM,
  DEP3_SOURCE,
  EOX_SOURCE,
  GROUND_SOURCES,
  GSI_SEAMLESS_SOURCE,
  IGN_BDORTHO_SOURCE,
  PDOK_ORTHO_SOURCE,
  RER_ORTHO_SOURCE,
  SWISSIMAGE_FRAMES_SOURCE,
  SWISSIMAGE_SOURCE,
  NAIP_FRAMES_SOURCE,
  NAIP_PC_ITEMS_SOURCE,
  NAIP_PC_SOURCE,
  NAIP_SOURCE,
  OSM_BUILDINGS_SOURCE,
  TREES_SOURCE,
  USGS_LIDAR_SOURCE,
  buildingsQuery,
  dep3Covers,
  dep3TileUrl,
  groundDoorPath,
  groundUpstreamUrl,
  imageryCreditLines,
  imageryDates,
  imageryFallback,
  imageryFrame,
  imageryFramesSource,
  imageryProvenance,
  imagerySourceFor,
  imagerySourceForTile,
  isNaip,
  limitedSourceBudget,
  naipFrame,
  naipFramesUrl,
  naipItem,
  naipPcItemsUrl,
  naipPcTileUrl,
  naipTileUrl,
  parseGroundDoorPath,
  swissimageFrame,
  takeDaily,
  tileLonLatBounds,
  tileMercatorBounds,
  tileUv,
  type GroundSource,
} from "./ground-sources.js";
import { readFileSync } from "node:fs";
import { tileForGeodetic, tileNorthWest } from "./terrain.js";
import { readFloatTiff, writeFloatTiff } from "./tiff.js";

const EAST_PEAK_9x9_LZW = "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";

test("a tile's bounds are the same ground in degrees, in Web Mercator and as a texture's corners", () => {
  const t = tileForGeodetic({ latDeg: 37.9235, lonDeg: -122.5965, heightM: 0 }, 16);
  const [w, s, e, n] = tileLonLatBounds(t);
  const nw = tileNorthWest(t), se = tileNorthWest({ z: 16, x: t.x + 1, y: t.y + 1 });
  assert.ok(Math.abs(w - nw.lonDeg) < 1e-9 && Math.abs(n - nw.latDeg) < 1e-9 && Math.abs(e - se.lonDeg) < 1e-9 && Math.abs(s - se.latDeg) < 1e-9);
  const [u0, v0] = tileUv(t, n, w), [u1, v1] = tileUv(t, s, e);
  assert.ok(Math.abs(u0) < 1e-9 && Math.abs(v0) < 1e-9 && Math.abs(u1 - 1) < 1e-9 && Math.abs(v1 - 1) < 1e-9);
  const [minX, , maxX] = tileMercatorBounds(t);
  assert.ok(Math.abs(maxX - minX - 611.4962) < 1e-3, "a zoom-16 tile is 611.5 Web-Mercator metres wide");
  assert.match(naipTileUrl(t), /USGSNAIPPlus\/ImageServer\/exportImage\?bbox=-13647\d+\.\d{3},4568\d+\.\d{3},.*size=512,512&format=jpg/);
  assert.match(dep3TileUrl(t), /3DEPElevation.*size=257,258.*pixelType=F32.*compression=LZW/);
  assert.match(buildingsQuery(t), /way\["building"\]\(37\.92\d+,-122\.60\d+,37\.92\d+,-122\.59\d+\)/);
});

test("the door's paths round-trip, and a key a source does not publish is refused", () => {
  assert.deepEqual(parseGroundDoorPath(groundDoorPath(NAIP_SOURCE, "17/20906/50590")), { source: NAIP_SOURCE, key: "17/20906/50590" });
  assert.equal(groundDoorPath(DEP3_SOURCE, "16/1/2"), "/platform/v1/matrix/ground/3dep/16/1/2.tif");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/3dep/13/1/2.tif"), null, "3DEP tiles start at zoom 14");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/naip/17/20906/50590.png"), null, "the wrong extension");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/osm-buildings/15/1/1.json"), null, "buildings are zoom 16 tiles");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/esri/1/1/1.jpg"), null, "not a source");
  const lidar = parseGroundDoorPath("/platform/v1/matrix/ground/usgs-lidar/USGS_LPC_CA_NoCal_Wildfires_B5b_QL1_2018/ept-data/8-120-80-3.laz");
  assert.equal(lidar?.source, USGS_LIDAR_SOURCE);
  assert.equal(groundUpstreamUrl(USGS_LIDAR_SOURCE, lidar!.key), "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/USGS_LPC_CA_NoCal_Wildfires_B5b_QL1_2018/ept-data/8-120-80-3.laz");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/usgs-lidar/ARRA-CA_GoldenGate_2010/ept.json")?.source, USGS_LIDAR_SOURCE, "a name with a hyphen is a dataset");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/usgs-lidar/-X_2018/ept.json"), null);
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/usgs-lidar/../secrets/ept.json"), null);
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/usgs-lidar/X_2018/ept-data/../../a.laz"), null);
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/trees/16/10449/25296.json")?.source, TREES_SOURCE);
  assert.equal(OSM_BUILDINGS_SOURCE.licence, "ODbL-1.0");
});

test("the daily budget holds each source to its own limit, per UTC day, and a refusal is not counted", () => {
  let c = {};
  for (let i = 0; i < 3; i++) c = takeDaily(c, "naip", "2026-11-02", 3).counts;
  const spent = takeDaily(c, "naip", "2026-11-02", 3);
  assert.equal(spent.ok, false);
  assert.deepEqual(spent.counts, { "naip@2026-11-02": 3 });
  const tomorrow = takeDaily(spent.counts, "naip", "2026-11-03", 3);
  assert.deepEqual([tomorrow.ok, tomorrow.counts], [true, { "naip@2026-11-03": 1 }], "a new day starts at zero and drops the last");
  const b = limitedSourceBudget({ naip: 2 });
  assert.deepEqual([b.take("naip", "d"), b.take("naip", "d"), b.take("naip", "d"), b.take("unlisted", "d")], [true, true, false, true]);
  assert.deepEqual(b.counts(), { "naip@d": 2, "unlisted@d": 1 });
});

test("a real 3DEP LZW float TIFF decodes to East Peak's heights, and a written TIFF reads back", () => {
  const r = readFloatTiff(Buffer.from(EAST_PEAK_9x9_LZW, "base64"));
  assert.deepEqual([r.width, r.height], [9, 9]);
  const max = Math.max(...r.data), min = Math.min(...r.data);
  // East Peak is 784 m; 9 samples 38 m apart around it reach 775 m, and the slopes fall to about 617 m.
  assert.ok(max > 770 && max < 785, `max ${max}`);
  assert.ok(min > 600 && min < 630, `min ${min}`);
  assert.ok(r.data.every(Number.isFinite));
  const back = readFloatTiff(writeFloatTiff(r));
  assert.deepEqual(Array.from(back.data), Array.from(r.data));
});

// What the NAIP catalog answered at the summit of Mt Tamalpais on 2026-11-03 (trimmed): the frame m_3712204_sw_10_060_20220519
// among the service's undated overview rows.
const CATALOG_TAM = { features: [{ attributes: { Name: "Ov_i02_L09_R00000000_C00000000", acquisition_date: null } }, { attributes: { Name: "m_3712204_sw_10_060_20220519", acquisition_date: 1652918400000 } }] };

test("imagery is NAIP where it flies, a national programme where one covers, and EOX's Sentinel-2 cloudless 2016 elsewhere, each with its licence, credit and limit", () => {
  const at = (lat: number, lon: number) => imagerySourceFor(lat, lon).id;
  assert.equal(at(37.9235, -122.5965), "naip-pc", "Mt Tamalpais");
  assert.equal(at(47.6, -122.3), "naip-pc", "Seattle");
  assert.equal(at(21.3, -157.85), "naip-pc", "Honolulu");
  assert.equal(at(18.4, -66.1), "naip-pc", "San Juan");
  assert.equal(at(46.02, 7.65), "swissimage", "the Alps above Zermatt");
  assert.equal(at(48.86, 2.35), "ign-bdortho", "Paris");
  assert.equal(at(35.36, 138.73), "gsi-seamlessphoto", "Mt Fuji, in Japan");
  assert.equal(at(45.93, 7.63), "eox-s2-2016", "Breuil-Cervinia, the Italian side of the Matterhorn");
  assert.equal(at(51.5, -0.12), "eox-s2-2016", "London: no open national programme read");
  assert.equal(at(59.91, 10.75), "eox-s2-2016", "Oslo: Norge i bilder is not open");
  assert.equal(at(49.28, -123.12), "eox-s2-2016", "Vancouver is past the border");
  assert.equal(at(43.65, -79.4), "eox-s2-2016", "Toronto is past the lake");
  assert.equal(at(19.4, -99.1), "eox-s2-2016", "Mexico City");
  assert.deepEqual([EOX_SOURCE.licence, EOX_SOURCE.layer, EOX_SOURCE.dailyLimit], ["CC-BY-4.0", "imagery", 5_000]);
  assert.equal(EOX_SOURCE.attribution, "EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)");
  assert.ok(GROUND_SOURCES.includes(EOX_SOURCE) && GROUND_SOURCES.includes(NAIP_FRAMES_SOURCE), "both are in the one door's table");
  const budget = limitedSourceBudget();
  for (let i = 0; i < EOX_SOURCE.dailyLimit; i++) assert.ok(budget.take(EOX_SOURCE.id, "d"));
  assert.equal(budget.take(EOX_SOURCE.id, "d"), false, "EOX is held to its own daily limit");
  assert.equal(budget.take(NAIP_SOURCE.id, "d"), true, "and NAIP's is separate");
});

test("an EOX tile has the terrain tile's extent, the door names it, and a zoom outside its range is refused", () => {
  const fuji = tileForGeodetic({ latDeg: 35.3606, lonDeg: 138.7274, heightM: 0 }, 13);
  assert.equal(imagerySourceForTile(fuji), EOX_SOURCE, "GSI's seamless photo starts at zoom 14");
  const url = new URL(groundUpstreamUrl(EOX_SOURCE, `${fuji.z}/${fuji.x}/${fuji.y}`)!);
  assert.equal(url.origin + url.pathname, "https://tiles.maps.eox.at/wms");
  assert.deepEqual([url.searchParams.get("layers"), url.searchParams.get("srs"), url.searchParams.get("width"), url.searchParams.get("height")], ["s2cloudless_3857", "EPSG:3857", "512", "512"]);
  assert.deepEqual(url.searchParams.get("bbox")!.split(",").map(Number), tileMercatorBounds(fuji).map((v) => Number(v.toFixed(3))));
  assert.deepEqual(parseGroundDoorPath(groundDoorPath(EOX_SOURCE, "14/14370/6460")), { source: EOX_SOURCE, key: "14/14370/6460" });
  assert.equal(groundDoorPath(EOX_SOURCE, "14/1/2"), "/platform/v1/matrix/ground/eox-s2-2016/14/1/2.jpg");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/eox-s2-2016/7/1/2.jpg"), null, "below zoom 8");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/eox-s2-2018/14/1/2.jpg"), null, "a later vintage is not a source: it is non-commercial");
  const madrid = tileForGeodetic({ latDeg: 40.42, lonDeg: -3.70, heightM: 0 }, 14);
  assert.deepEqual(imageryProvenance(imagerySourceForTile(madrid)), { kind: "observed", source: EOX_SOURCE.name, licence: "CC-BY-4.0", attribution: EOX_SOURCE.attribution, date: "2016" });
});

test("a NAIP tile's provenance names the flight's day, read from the catalog's dated feature", () => {
  const tam = tileForGeodetic({ latDeg: 37.9235, lonDeg: -122.5965, heightM: 0 }, 17);
  assert.equal(imagerySourceForTile(tam), NAIP_PC_SOURCE, "the Planetary Computer's NAIP first");
  assert.equal(imageryFallback(NAIP_PC_SOURCE), NAIP_SOURCE, "The National Map's, with its own catalog, when it does not answer");
  const url = new URL(groundUpstreamUrl(NAIP_FRAMES_SOURCE, `${tam.z}/${tam.x}/${tam.y}`)!);
  assert.equal(url.pathname, "/arcgis/rest/services/USGSNAIPPlus/ImageServer/query");
  assert.equal(url.searchParams.get("where"), "acquisition_date IS NOT NULL");
  const [lon, lat] = url.searchParams.get("geometry")!.split(",").map(Number);
  const [w, s, e, n] = tileLonLatBounds(tam);
  assert.ok(Math.abs(lon! - (w + e) / 2) < 1e-6 && Math.abs(lat! - (s + n) / 2) < 1e-6, "the catalog is asked at the tile's centre");
  assert.equal(naipFramesUrl(tam), url.href);
  assert.deepEqual(naipFrame(CATALOG_TAM), { date: "2022-05-19", name: "m_3712204_sw_10_060_20220519" });
  const p = imageryProvenance(NAIP_SOURCE, naipFrame(CATALOG_TAM));
  assert.deepEqual([p.kind, p.licence, p.date], ["observed", "public-domain", "2022-05-19"]);
  const newest = naipFrame({ features: [{ attributes: { Name: "a", acquisition_date: 1652918400000 } }, { attributes: { Name: "b", acquisition_date: 1560000000000 } }] });
  assert.equal(newest?.name, "a", "where frames overlap the newest shows");
  assert.equal(naipFrame({ features: [{ attributes: { Name: "Ov_i02_L01", acquisition_date: null } }] }), null, "overview rows have no date: outside NAIP");
  assert.equal(naipFrame({ error: { code: 400 } }), null);
  assert.equal(naipFrame(null), null);
  assert.equal(imageryProvenance(NAIP_SOURCE, null).date, undefined, "a catalog that did not answer leaves the date unknown, not made up");
});

test("the Planetary Computer's NAIP tile is the terrain tile's own extent, and its date is the newest item at the tile's centre", () => {
  const tam = tileForGeodetic({ latDeg: 37.9235, lonDeg: -122.5965, heightM: 0 }, 17);
  const key = `${tam.z}/${tam.x}/${tam.y}`;
  // WebMercatorQuad's z/x/y is the same quadtree; @2x is 512 px, IMAGERY_PX.
  const tile = new URL(naipPcTileUrl(tam, "pc1.1.abc"));
  assert.equal(tile.pathname, `/api/data/v1/mosaic/pc1.1.abc/tiles/WebMercatorQuad/${key}@2x`);
  assert.deepEqual([tile.searchParams.get("collection"), tile.searchParams.get("assets"), tile.searchParams.get("format")], ["naip", "image", "jpg"]);
  assert.match(groundUpstreamUrl(NAIP_PC_SOURCE, key)!, /\/mosaic\/\{naip-search\}\/tiles\//, "the door puts the registered search's id there");
  const items = new URL(groundUpstreamUrl(NAIP_PC_ITEMS_SOURCE, key)!);
  assert.equal(items.href, naipPcItemsUrl(tam));
  assert.deepEqual([items.searchParams.get("collections"), items.searchParams.get("sortby"), items.searchParams.get("limit")], ["naip", "-datetime", "1"]);
  const [lon, lat] = (JSON.parse(items.searchParams.get("intersects")!) as { coordinates: [number, number] }).coordinates;
  const [w, s, e, n] = tileLonLatBounds(tam);
  assert.ok(Math.abs(lon - (w + e) / 2) < 1e-6 && Math.abs(lat - (s + n) / 2) < 1e-6, "asked at the tile's centre");
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/naip-pc/10/163/395.jpg"), null, "the tiler starts at zoom 11");
  assert.equal(naipItem({ features: [] }), null, "no item: outside NAIP, so the tile is EOX's");
  assert.equal(naipItem({ code: "BadRequest" }), null);
  assert.deepEqual(imageryProvenance(NAIP_PC_SOURCE, naipItem({ features: [{ id: "x", properties: { datetime: "2022-05-18T16:00:00Z" } }] })), {
    kind: "observed",
    source: NAIP_PC_SOURCE.name,
    licence: "public-domain",
    attribution: NAIP_PC_SOURCE.attribution,
    date: "2022-05-18",
  });
});

// The answer of swisstopo's identify at Zermatt's church (2026-11-03): the 1 km SWISSIMAGE tile 2624_1096, flown 2023.
const IDENTIFY_ZERMATT = { results: [{ layerBodId: "ch.swisstopo.images-swissimage-dop10.metadata", featureId: "2624_1096", id: "2624_1096", attributes: { datenstand: "2023", resolution: "25 cm", label: "2624_1096" } }] };

test("a tile wears a national programme only when the programme covers all of it, and its provenance names the source and the date", () => {
  const tile = (latDeg: number, lonDeg: number, z: number) => tileForGeodetic({ latDeg, lonDeg, heightM: 0 }, z);
  // Zermatt and Nikko, the published regions: their tiles wear SWISSIMAGE and GSI's seamless photo.
  const zermatt = tile(46.0207, 7.7491, 17), nikko = tile(36.758, 139.599, 17);
  assert.equal(imagerySourceForTile(zermatt), SWISSIMAGE_SOURCE);
  assert.equal(imagerySourceForTile(nikko), GSI_SEAMLESS_SOURCE);
  assert.equal(imagerySourceForTile(tile(52.37, 4.90, 17)), PDOK_ORTHO_SOURCE, "Amsterdam");
  assert.equal(imagerySourceForTile(tile(45.92, 6.87, 16)), IGN_BDORTHO_SOURCE, "Chamonix");
  assert.equal(imagerySourceForTile(tile(45.0327, 9.735, 17)), RER_ORTHO_SOURCE, "Le Mose, Piacenza (TalOS's warehouse)");
  assert.equal(imagerySourceForTile(tile(45.0327, 9.735, 11)), EOX_SOURCE, "a zoom-11 tile reaches past the Piacenza block");
  assert.equal(imagerySourceForTile(tile(44.80, 10.33, 17)), EOX_SOURCE, "Parma: flown on its own, outside the Piacenza block");
  // A tile across a border or a coast, or coarser than the programme's zooms, keeps EOX: never a white or missing part.
  assert.equal(imagerySourceForTile(tile(45.97, 7.66, 12)), EOX_SOURCE, "a zoom-12 tile over the Matterhorn reaches into Italy");
  assert.equal(imagerySourceForTile(tile(36.758, 139.599, 13)), EOX_SOURCE, "GSI's tiles start at zoom 14");
  assert.equal(imagerySourceForTile(tile(35.1, 139.3, 14)), EOX_SOURCE, "Sagami Bay's water: GSI has no picture of the sea");
  assert.equal(imagerySourceForTile(tile(37.9235, -122.5965, 17)), NAIP_PC_SOURCE, "NAIP comes first where it flies");

  // Each source's request: a WMS GetMap of the tile's own bounds at 512 px, or GSI's tile of the same z/x/y.
  const swiss = new URL(groundUpstreamUrl(SWISSIMAGE_SOURCE, `${zermatt.z}/${zermatt.x}/${zermatt.y}`)!);
  assert.equal(swiss.origin, "https://wms.geo.admin.ch");
  assert.deepEqual([swiss.searchParams.get("LAYERS"), swiss.searchParams.get("CRS"), swiss.searchParams.get("WIDTH")], ["ch.swisstopo.swissimage-product", "EPSG:3857", "512"]);
  assert.deepEqual(swiss.searchParams.get("BBOX")!.split(",").map(Number), tileMercatorBounds(zermatt).map((v) => Number(v.toFixed(3))));
  assert.equal(groundUpstreamUrl(GSI_SEAMLESS_SOURCE, `${nikko.z}/${nikko.x}/${nikko.y}`), `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/17/${nikko.x}/${nikko.y}.jpg`);
  assert.equal(groundUpstreamUrl(GSI_SEAMLESS_SOURCE, "13/7270/3220"), null, "GSI publishes no zoom 13");
  assert.match(groundUpstreamUrl(IGN_BDORTHO_SOURCE, "16/33896/23361")!, /^https:\/\/data\.geopf\.fr\/wms-r\/wms\?.*LAYERS=ORTHOIMAGERY\.ORTHOPHOTOS\.BDORTHO&/);
  assert.match(groundUpstreamUrl(PDOK_ORTHO_SOURCE, "17/67322/43067")!, /^https:\/\/service\.pdok\.nl\/hwh\/luchtfotorgb\/wms\/v1_0\?.*LAYERS=2026_orthoHR&/);
  assert.match(groundUpstreamUrl(RER_ORTHO_SOURCE, "17/69080/47133")!, /^https:\/\/servizigis\.regione\.emilia-romagna\.it\/wms\/rer2023_24_rgb\?.*LAYERS=RER2023_24_RGB&.*CRS=EPSG:3857/);
  assert.deepEqual(parseGroundDoorPath(groundDoorPath(SWISSIMAGE_SOURCE, "17/68353/46597")), { source: SWISSIMAGE_SOURCE, key: "17/68353/46597" });

  // The dates: SWISSIMAGE's from its 1 km division at the tile's centre, PDOK's its layer's year, IGN's the range of
  // its flights with how it was read, GSI's none but the day it published the file, EOX's 2016.
  assert.equal(imageryFramesSource(SWISSIMAGE_SOURCE), SWISSIMAGE_FRAMES_SOURCE);
  assert.match(groundUpstreamUrl(SWISSIMAGE_FRAMES_SOURCE, `${zermatt.z}/${zermatt.x}/${zermatt.y}`)!, /identify\?geometry=7\.74\d+,46\.02\d+&.*layers=all:ch\.swisstopo\.images-swissimage-dop10\.metadata/);
  assert.deepEqual(swissimageFrame(IDENTIFY_ZERMATT), { date: "2023", name: "2624_1096" });
  assert.equal(swissimageFrame({ results: [] }), null, "outside SWISSIMAGE: no flight year");
  const ch = imageryProvenance(SWISSIMAGE_SOURCE, imageryFrame(SWISSIMAGE_SOURCE, IDENTIFY_ZERMATT));
  assert.deepEqual([ch.source, ch.licence, ch.date, ch.attribution], [SWISSIMAGE_SOURCE.name, "swisstopo-OGD", "2023", "Imagery: © swisstopo (SWISSIMAGE); lake centres include material © (2016-2018) Planet"]);
  assert.equal(imageryProvenance(SWISSIMAGE_SOURCE, null).date, undefined, "a division that did not answer leaves the date unknown");
  assert.deepEqual([imageryProvenance(PDOK_ORTHO_SOURCE).date, imageryProvenance(PDOK_ORTHO_SOURCE).licence], ["2026", "CC-BY-4.0"]);
  const it = imageryProvenance(RER_ORTHO_SOURCE);
  assert.deepEqual([it.date, it.licence], ["2023/2024", "CC-BY-4.0"]);
  assert.match(it.attribution, /Regione Emilia-Romagna, CC BY 4\.0/);
  const fr = imageryProvenance(IGN_BDORTHO_SOURCE);
  assert.deepEqual([fr.date, fr.licence], ["2023/2026", "Etalab-2.0"]);
  assert.match(fr.method!, /département is not resolved/);
  const jp = imageryProvenance(GSI_SEAMLESS_SOURCE, null, "2025-08-13");
  assert.deepEqual([jp.kind, jp.date, jp.published, jp.licence], ["observed", undefined, "2025-08-13", "PDL-1.0"]);
  assert.match(jp.attribution, /地理院タイル/);
  for (const s of [SWISSIMAGE_SOURCE, GSI_SEAMLESS_SOURCE, IGN_BDORTHO_SOURCE, PDOK_ORTHO_SOURCE, RER_ORTHO_SOURCE, SWISSIMAGE_FRAMES_SOURCE]) {
    assert.ok(GROUND_SOURCES.includes(s) && Number.isFinite(s.dailyLimit) && s.dailyLimit > 0, `${s.id} is in the door's table with a daily limit`);
  }
});

test("the credit of a picture names every source drawn, from the tiles' provenance, public domain ones too", () => {
  const naip = imageryProvenance(NAIP_SOURCE, { date: "2022-05-19" }), eox = imageryProvenance(EOX_SOURCE);
  assert.deepEqual(imageryCreditLines([naip, naip, eox, naip]), [NAIP_SOURCE.attribution, EOX_SOURCE.attribution]);
  assert.deepEqual(imageryCreditLines([naip, naip]), [NAIP_SOURCE.attribution], "NAIP alone is still credited");
  assert.deepEqual(imageryCreditLines([]), []);
});

// Real tile metadata (fixtures/imagery-metadata.json): two NAIP catalog answers of the Bay Area, a SWISSIMAGE division's
// identify at Zermatt, and the Last-Modified GSI served a Nikko tile with.
const META = JSON.parse(readFileSync(new URL("./fixtures/imagery-metadata.json", import.meta.url), "utf8")) as {
  naipFrames: Record<string, unknown>;
  naipPcItems: Record<string, unknown>;
  swissimageFrames: Record<string, unknown>;
  gsiLastModified: Record<string, string>;
};
const tileOf = (k: string) => {
  const [z, x, y] = k.split("/").map(Number);
  return { z: z!, x: x!, y: y! };
};
/** A tile's imagery provenance as the door and the viewer make it, from its source's real answer. */
const provenanceOf = (k: string, naip: GroundSource = NAIP_PC_SOURCE) => {
  const placed = imagerySourceForTile(tileOf(k));
  // A NAIP tile is read as either service gives it: the Planetary Computer's (first) or The National Map's (its fallback).
  const source = isNaip(placed) ? naip : placed;
  const frames = imageryFramesSource(source);
  const answer =
    frames === NAIP_PC_ITEMS_SOURCE ? META.naipPcItems[k] : frames === NAIP_FRAMES_SOURCE ? META.naipFrames[k] : frames === SWISSIMAGE_FRAMES_SOURCE ? META.swissimageFrames[k] : undefined;
  const lm = META.gsiLastModified[k];
  return imageryProvenance(source, answer === undefined ? null : imageryFrame(source, answer), lm ? new Date(lm).toISOString().slice(0, 10) : undefined);
};

test("each tile carries its own imagery date from its source's real answer, and a view of two flights says it mixes dates", () => {
  const fort = provenanceOf("16/10471/25322"), marin = provenanceOf("16/10445/25298");
  assert.deepEqual([fort.source, fort.date, marin.date], [NAIP_PC_SOURCE.name, "2022-05-18", "2022-05-19"], "the two NAIP flights, a day apart");
  // Both services name the same flights: the catalogs were read on different days and agree.
  const [fortUsgs, marinUsgs] = [provenanceOf("16/10471/25322", NAIP_SOURCE), provenanceOf("16/10445/25298", NAIP_SOURCE)];
  assert.deepEqual([fortUsgs.source, fortUsgs.date, marinUsgs.date], [NAIP_SOURCE.name, "2022-05-18", "2022-05-19"]);
  // At Fort Point they name neighbouring quarter-quads of one quad (they overlap at their edges), flown the same day.
  assert.deepEqual([naipItem(META.naipPcItems["16/10471/25322"])?.name, naipFrame(META.naipFrames["16/10471/25322"])?.name], ["ca_m_3712213_sw_10_060_20220518", "m_3712213_nw_10_060_20220518"]);
  const zermatt = provenanceOf("10/533/362");
  assert.deepEqual([zermatt.source, zermatt.date], [SWISSIMAGE_SOURCE.name, "2023"], "SWISSIMAGE's division flown in 2023");
  const nikko = provenanceOf("14/14540/6386");
  assert.deepEqual([nikko.source, nikko.date, nikko.published], [GSI_SEAMLESS_SOURCE.name, undefined, "2025-08-13"], "GSI dates no tile: only the day it published it");

  const one = imageryDates([fort, fort, fort]);
  assert.deepEqual([one.mixed, one.note], [false, "imagery of 2022-05-18"]);
  const two = imageryDates([fort, marin, marin]);
  assert.equal(two.mixed, true);
  assert.equal(two.note, "mixed dates: 2022-05-18 to 2022-05-19 (2 dates)");
  assert.deepEqual(two.dated.map((r) => [r.date, r.tiles]), [["2022-05-18", 1], ["2022-05-19", 2]]);
  // A view across sources: EOX's 2016 mosaic, a NAIP flight, and a GSI tile with no date of its own.
  const world = imageryDates([imageryProvenance(EOX_SOURCE), marin, nikko]);
  assert.deepEqual([world.mixed, world.oldest, world.newest], [true, "2016", "2022-05-19"]);
  assert.match(world.note, /^mixed dates: 2016 to 2022-05-19 \(2 dates\); 1 tile undated \(.*published 2025-08-13\)$/);
  // IGN's one date is a range of flights: the view is mixed even with one source.
  const france = imageryDates([imageryProvenance(IGN_BDORTHO_SOURCE)]);
  assert.deepEqual([france.mixed, france.oldest, france.newest, france.note], [true, "2023", "2026", "mixed dates: 2023 to 2026 (one range)"]);
  assert.equal(imageryDates([]).note, "no imagery drawn");
});

test("a tile outside NAIP's coverage never asks NAIP, from either service, at any zoom; Hong Kong's tiles ask the Lands Department or EOX", () => {
  const tileAt = (lat: number, lon: number, z: number) => tileForGeodetic({ latDeg: lat, lonDeg: lon, heightM: 0 }, z);
  const asksNaip = (t: { z: number; x: number; y: number }) => {
    const s = imagerySourceForTile(t);
    return isNaip(s) || [s, imageryFallback(s)].some((x) => x !== null && isNaip(x));
  };
  for (let z = 6; z <= 18; z++) {
    for (let lat = 21.9; lat <= 22.7; lat += 0.05)
      for (let lon = 113.7; lon <= 114.6; lon += 0.05) {
        const t = tileAt(lat, lon, z);
        assert.equal(asksNaip(t), false, `Hong Kong ${lat.toFixed(2)},${lon.toFixed(2)} at zoom ${z}`);
        const id = imagerySourceForTile(t).id;
        assert.ok(id === "landsd-imagery" || id === "eox-s2-2016", `${id} over Hong Kong at zoom ${z}`);
        if (id === "landsd-imagery") assert.ok(z >= 11, "the Lands Department's tiles start at zoom 11");
      }
    // A coarse tile of the world's other side: Europe, Japan, Australia.
    for (const [lat, lon] of [[51.5, -0.12], [35.68, 139.7], [-33.87, 151.2], [1.35, 103.8]] as const) assert.equal(asksNaip(tileAt(lat, lon, z)), false, `${lat},${lon} at zoom ${z}`);
  }
  // Where NAIP flies, from the Planetary Computer's tiler (it starts at zoom 11), with The National Map's as the fallback.
  for (const [lat, lon] of [[37.82, -122.49], [47.6, -122.3], [21.3, -157.85]] as const) {
    assert.equal(imagerySourceForTile(tileAt(lat, lon, 14)).id, "naip-pc", `${lat},${lon}`);
    assert.equal(imagerySourceForTile(tileAt(lat, lon, 9)).id, "eox-s2-2016", "a tile coarser than the tiler's first zoom is EOX's");
  }
  assert.equal(imageryFallback(imagerySourceForTile(tileAt(37.82, -122.49, 14)))?.id, "naip");
  assert.equal(imageryFallback(imagerySourceForTile(tileAt(22.3, 114.17, 14))), null, "a Hong Kong tile has no NAIP to fall back to");
});

test("3DEP's heights are asked only where 3DEP covers the tile: never round Hong Kong, at the Golden Gate from zoom 16", async () => {
  const { tileSources } = await import("./region-prefetch.js");
  const tileAt = (lat: number, lon: number, z: number) => tileForGeodetic({ latDeg: lat, lonDeg: lon, heightM: 0 }, z);
  // Outside the United States the service answers zeros, not no-data: a ride over Victoria Harbour drew 105 tiles as a
  // plane at 0 m (2026-11-07).
  for (let z = DEP3_FROM_ZOOM; z <= 18; z++)
    for (let lat = 21.9; lat <= 22.7; lat += 0.05)
      for (let lon = 113.7; lon <= 114.6; lon += 0.05) {
        const t = tileAt(lat, lon, z);
        assert.equal(dep3Covers(t), false, `Hong Kong ${lat.toFixed(2)},${lon.toFixed(2)} at zoom ${z}`);
        assert.equal(tileSources(t)[0], "terrarium");
      }
  for (const [lat, lon] of [[37.82, -122.49], [47.6, -122.3], [21.3, -157.85], [18.4, -66.1]] as const) {
    assert.equal(tileSources(tileAt(lat, lon, DEP3_FROM_ZOOM))[0], DEP3_SOURCE.id, `${lat},${lon}`);
    assert.equal(tileSources(tileAt(lat, lon, DEP3_FROM_ZOOM - 1))[0], "terrarium", "coarser than zoom 16 is terrarium's");
  }
  // A tile across the border is not 3DEP's: Tijuana's half of it would be zeros.
  assert.equal(dep3Covers(tileAt(32.5, -117.05, 16)), false);
});
