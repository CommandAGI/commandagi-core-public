// THE SOURCES OF THE PHOTOREAL GROUND — which upstream gives each layer of a georeferenced world, how a tile of the
// terrain quadtree names a request to it, what its terms allow, and how many requests a day we make of it
// (docs/worlds-and-runs.md § the Matrix's photoreal ground; the licence evidence is docs/research/matrix-photoreal.md).
//
// Every layer drawn from these sources carries a `GroundProvenance`: the source, its licence and credit, the date of
// the data where the source gives one, and whether a value is OBSERVED (the source's measurement), DERIVED (computed
// from observed data by a rule named in `method`) or SYNTHETIC (made up where the data is absent). A synthetic value is
// never drawn or reported as observed.
//
// Pure: names and arithmetic, and one fetch with the caller's `fetch` (`fetchGroundUpstream`, which registers the
// Planetary Computer's mosaic first). The local host and the api worker fetch and cache what these URLs name, each
// through the one door `/platform/v1/matrix/ground/<source>/…`, and ask the source's daily budget before each upstream fetch.

import type { TileCoord } from "./terrain.js";
import type { SourceBudget } from "./source.js";
import { BLACK_MARBLE, blackMarbleTileUrl, ROAD_LAMPS } from "./night-lights.js";

/** Half the Web-Mercator world's width (m): EPSG:3857 runs from −this to +this on both axes. */
export const MERCATOR_HALF = 20_037_508.342789244;

/** A tile's bounds in EPSG:3857 metres: [minX, minY, maxX, maxY]. */
export function tileMercatorBounds(t: TileCoord): [number, number, number, number] {
  const w = (2 * MERCATOR_HALF) / 2 ** t.z;
  const minX = -MERCATOR_HALF + t.x * w;
  const maxY = MERCATOR_HALF - t.y * w;
  return [minX, maxY - w, minX + w, maxY];
}

/** A tile's bounds in degrees: [west, south, east, north]. */
export function tileLonLatBounds(t: TileCoord): [number, number, number, number] {
  const [minX, minY, maxX, maxY] = tileMercatorBounds(t);
  return [mercToLon(minX), mercToLat(minY), mercToLon(maxX), mercToLat(maxY)];
}

export function lonToMerc(lonDeg: number): number {
  return (lonDeg / 180) * MERCATOR_HALF;
}
export function latToMerc(latDeg: number): number {
  return (Math.log(Math.tan(Math.PI / 4 + (latDeg * Math.PI) / 360)) / Math.PI) * MERCATOR_HALF;
}
export function mercToLon(x: number): number {
  return (x / MERCATOR_HALF) * 180;
}
export function mercToLat(y: number): number {
  return (Math.atan(Math.exp((y / MERCATOR_HALF) * Math.PI)) * 360) / Math.PI - 90;
}

/** Where a place falls inside a tile, as image coordinates: u east 0→1, v south 0→1 (a texture's UV is (u, 1 − v)). */
export function tileUv(t: TileCoord, latDeg: number, lonDeg: number): [number, number] {
  const [minX, minY, maxX, maxY] = tileMercatorBounds(t);
  return [(lonToMerc(lonDeg) - minX) / (maxX - minX), (maxY - latToMerc(latDeg)) / (maxY - minY)];
}

// ── provenance ──────────────────────────────────────────────────────────────────────────────────────────────────

export type ProvenanceKind = "observed" | "derived" | "synthetic";

/** Where a drawn thing comes from. Every layer, tile, building and tree carries one. */
export interface GroundProvenance {
  kind: ProvenanceKind;
  source: string;
  licence: string;
  attribution: string;
  /** The data's own date (ISO), where the source gives one: a NAIP frame's acquisition, a LiDAR survey's year. */
  date?: string;
  /** For derived and synthetic values: the rule that made them. For a date that is a range: how it was read. */
  method?: string;
  /**
   * The day the source published this file (its `Last-Modified`), where the source gives no date of the data itself
   * (GSI's seamless photo): when the picture was put out, not when it was taken.
   */
  published?: string;
}

// ── the sources ─────────────────────────────────────────────────────────────────────────────────────────────────

export type GroundLayer = "imagery" | "elevation" | "buildings" | "features" | "lidar" | "trees" | "captures" | "lights";

export interface GroundSource {
  id: string;
  layer: GroundLayer;
  name: string;
  minZoom: number;
  maxZoom: number;
  /** The file the door stores and serves for one key (its extension and media type). */
  ext: "jpg" | "tif" | "json" | "laz" | "spz" | "hcm1";
  contentType: string;
  licence: string;
  attribution: string;
  /** What the terms allow us, as read on the terms page (docs/research/matrix-photoreal.md cites each). */
  terms: string;
  /** The most upstream requests a day (UTC) the door makes of this source. A cache hit does not count. */
  dailyLimit: number;
  /** How long a stored tile stays fresh (s): published imagery and DEMs change on the order of a year. */
  maxAgeS: number;
  /**
   * An imagery source's date for every tile, as the source states it (an ISO year, or a range `2023/2026`), where no
   * catalog dates a tile. `vintageMethod` says how it was read.
   */
  vintage?: string;
  vintageMethod?: string;
  /** An imagery tile's pixels a side, where it is not `IMAGERY_PX` (an XYZ service's own 256 px tile). */
  tilePx?: number;
  /** A logo the source's terms require on the map face wherever its imagery is drawn (the address its owner serves it at). */
  logo?: string;
}

const YEAR_S = 365 * 24 * 3600;
const MONTH_S = 30 * 24 * 3600;

/**
 * USDA NAIP and the USGS's high-resolution orthoimagery, as The National Map's NAIP Plus image service mosaics them
 * (0.6 m NAIP over the Bay Area, flown 2022-05-18/19). Public domain. One request is one tile's bounds at `IMAGERY_PX`
 * square, in Web Mercator, so an imagery tile has exactly the extent of the terrain tile it drapes.
 */
export const NAIP_SOURCE: GroundSource = Object.freeze({
  id: "naip",
  layer: "imagery",
  name: "USDA NAIP / USGS orthoimagery (The National Map, NAIP Plus)",
  minZoom: 8,
  maxZoom: 18,
  ext: "jpg",
  contentType: "image/jpeg",
  licence: "public-domain",
  attribution: "Imagery: USDA NAIP, USGS The National Map",
  terms: "U.S. Government work, public domain: may be cached, derived from and served; credit asked, not required",
  dailyLimit: 20_000,
  maxAgeS: YEAR_S,
});

/**
 * The NAIP catalog: which frame (flight) the NAIP image of a tile shows, and when it was flown. One request is the
 * catalog's `query` at the tile's centre, answered as JSON; its dated feature is the frame (the rows without a date are
 * the service's overview levels, which exist worldwide). Public domain, as NAIP. A tile whose answer has no dated feature
 * is outside NAIP's coverage (`naipFrame`).
 */
export const NAIP_FRAMES_SOURCE: GroundSource = Object.freeze({
  id: "naip-frames",
  layer: "imagery",
  name: "USDA NAIP frame catalog (The National Map, NAIP Plus)",
  minZoom: 8,
  maxZoom: 18,
  ext: "json",
  contentType: "application/json",
  licence: "public-domain",
  attribution: "Imagery: USDA NAIP, USGS The National Map",
  terms: "U.S. Government work, public domain: may be cached, derived from and served; credit asked, not required",
  dailyLimit: 20_000,
  maxAgeS: YEAR_S,
});

/**
 * USDA NAIP as Microsoft's Planetary Computer serves it: the same flights as cloud-optimized GeoTIFFs (the Bay Area's
 * newest is 2022-05-18, as at USGS), mosaicked newest flight first by the Planetary Computer's tiler. Each answer is the
 * tile's own Web-Mercator extent at `IMAGERY_PX` square. It answers 24 tiles at once in about 1.2 s each, where The
 * National Map's image service takes 25 to 90 s under the same load (measured 2026-11-07, docs/research/matrix-photoreal.md
 * § faster orthophotos), so this is NAIP's first source and `NAIP_SOURCE` its fallback (`imageryFallback`).
 *
 * The data is public domain. The service's terms are Microsoft's Supplemental Terms of Use for Planetary Computer
 * Previews (January 2023): commercial use is allowed (the maintainers' answer, microsoft/PlanetaryComputer#435), production
 * use is at our own risk with no SLA, and only an issued token may not be shared; we use no token. Nothing in the terms
 * limits caching. The tiler starts at zoom 11; coarser tiles are EOX's. Where no NAIP quad lies (open sea) the
 * mosaic is black, and the water surface covers it.
 */
export const NAIP_PC_SOURCE: GroundSource = Object.freeze({
  id: "naip-pc",
  layer: "imagery",
  name: "USDA NAIP (Microsoft Planetary Computer)",
  minZoom: 11,
  maxZoom: 18,
  ext: "jpg",
  contentType: "image/jpeg",
  licence: "public-domain",
  attribution: "Imagery: USDA NAIP, via Microsoft Planetary Computer",
  terms:
    "NAIP is a U.S. Government work, public domain. The Planetary Computer's Supplemental Terms of Use (2023-01): commercial use allowed, no SLA, no token used; caching not limited",
  dailyLimit: 20_000,
  maxAgeS: YEAR_S,
});

/**
 * The Planetary Computer's NAIP catalog (STAC): the newest NAIP item at a tile's centre, which is the one the mosaic
 * draws there, and its date. An answer with no item means the tile is outside NAIP (`naipItem`).
 */
export const NAIP_PC_ITEMS_SOURCE: GroundSource = Object.freeze({
  id: "naip-pc-items",
  layer: "imagery",
  name: "USDA NAIP item catalog (Microsoft Planetary Computer STAC)",
  minZoom: 11,
  maxZoom: 18,
  ext: "json",
  contentType: "application/json",
  licence: "public-domain",
  attribution: "Imagery: USDA NAIP, via Microsoft Planetary Computer",
  terms: NAIP_PC_SOURCE.terms,
  dailyLimit: 20_000,
  maxAgeS: YEAR_S,
});

/**
 * EOX's Sentinel-2 cloudless mosaic of 2016 (10 m), the imagery outside NAIP's coverage. CC BY 4.0, read on EOX's own
 * pages 2026-11-03 (docs/research/matrix-photoreal.md § imagery outside the US): the 2016 vintage may be used
 * commercially with the attribution, with no SLA, not redistributed as a standalone dataset, under a fair-use policy. Every
 * later vintage is CC BY-NC-SA and is NOT used. One request is one tile's bounds at `IMAGERY_PX` square, in Web Mercator,
 * from EOX's WMS (the layer `s2cloudless_3857` is the 2016 mosaic by its own capabilities abstract), so an EOX tile has
 * exactly the extent of the terrain tile it drapes, like a NAIP tile. The mosaic's pixels are 10 m: a tile finer than
 * zoom 14 is the same data enlarged.
 */
export const EOX_SOURCE: GroundSource = Object.freeze({
  id: "eox-s2-2016",
  layer: "imagery",
  name: "EOX Sentinel-2 cloudless 2016 (Copernicus Sentinel-2, 10 m)",
  minZoom: 8,
  maxZoom: 18,
  ext: "jpg",
  contentType: "image/jpeg",
  licence: "CC-BY-4.0",
  attribution: "EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)",
  terms: "CC BY 4.0 (the 2016 vintage only): cache, derive and serve with the attribution visible wherever the imagery is shown, on screenshots and video too; no SLA; fair use, so reasonable traffic; not resold as a standalone dataset",
  dailyLimit: 5_000,
  maxAgeS: YEAR_S,
});

/** The year of the EOX mosaic: the date its provenance carries. */
export const EOX_DATE = "2016";

// ── national orthophoto programmes, where their licence lets us cache, derive and serve ────────────────────────────
// Each was read on its own terms page on 2026-11-03 (docs/research/matrix-photoreal.md § national orthophotos). A tile
// wears one only when its four corners are inside the programme's coverage (`NATIONAL_COVERAGE`): outside it the
// services answer a white picture (swisstopo) or 404 (GSI), and a part-covered tile would be patched with that.

/**
 * swisstopo's SWISSIMAGE 10 cm (25 cm over the Alps), the current state of the product, from the federal WMS. The
 * layer `ch.swisstopo.swissimage-product` is SWISSIMAGE alone; `ch.swisstopo.swissimage` is not used, as it fills the
 * neighbouring countries with SPOT 5 pictures of 2004–05 (Airbus). swisstopo's OGD terms: "may be used, distributed and
 * made accessible … enriched and processed and also used commercially. A reference to the source is mandatory."
 * Over the centres of the 20 largest lakes the mosaic holds Planet's pictures, which swisstopo credits; so does this.
 * A tile's date is the flight year of the 1 km SWISSIMAGE tile at its centre (`SWISSIMAGE_FRAMES_SOURCE`).
 */
export const SWISSIMAGE_SOURCE: GroundSource = Object.freeze({
  id: "swissimage",
  layer: "imagery",
  name: "swisstopo SWISSIMAGE 10 cm (Federal Office of Topography swisstopo)",
  minZoom: 10,
  maxZoom: 18,
  ext: "jpg",
  contentType: "image/jpeg",
  licence: "swisstopo-OGD",
  attribution: "Imagery: © swisstopo (SWISSIMAGE); lake centres include material © (2016-2018) Planet",
  terms: "swisstopo OGD terms (version 1.3.2021): use, distribute, make accessible, process and use commercially, with the source named; excessive use of the geoservices may be restricted (fair use under the FSDI terms)",
  dailyLimit: 10_000,
  maxAgeS: YEAR_S,
});

/**
 * Which SWISSIMAGE flight a tile shows: swisstopo's division of SWISSIMAGE into 1 km tiles
 * (`ch.swisstopo.images-swissimage-dop10.metadata`), each with its flight year (`datenstand`, the year of more than 75 %
 * of its pixels) and resolution, asked by the federal API's `identify` at the tile's centre. Same terms as SWISSIMAGE.
 */
export const SWISSIMAGE_FRAMES_SOURCE: GroundSource = Object.freeze({
  id: "swissimage-frames",
  layer: "imagery",
  name: "swisstopo SWISSIMAGE 10 cm division (flight year per 1 km tile)",
  minZoom: 10,
  maxZoom: 18,
  ext: "json",
  contentType: "application/json",
  licence: "swisstopo-OGD",
  attribution: "© swisstopo",
  terms: SWISSIMAGE_SOURCE.terms,
  dailyLimit: 10_000,
  maxAgeS: YEAR_S,
});

/**
 * GSI's seamless photo (全国最新写真（シームレス）), the newest orthophoto of each place in Japan, as GSI Tiles: 256 px XYZ
 * tiles in Web Mercator, zoom 14–18. The door's key is GSI's own z/x/y, so a tile has the terrain tile's extent at
 * half the pixels of a WMS source. Category 2 of GSI's tile list ("基本測量成果以外で出典の記載のみで利用可能なもの"):
 * no Survey Act application, the source named. GSI's content terms are the Public Data License 1.0, which allows
 * commercial use and adaptation, asks that an edit be said to be one and by whom, and is compatible with CC BY 4.0. GSI
 * dates no tile: the provenance carries the day GSI published the file (`published`), not the flight's.
 */
export const GSI_SEAMLESS_SOURCE: GroundSource = Object.freeze({
  id: "gsi-seamlessphoto",
  layer: "imagery",
  name: "GSI Tiles seamless photo 全国最新写真（シームレス） (Geospatial Information Authority of Japan)",
  minZoom: 14,
  maxZoom: 18,
  ext: "jpg",
  contentType: "image/jpeg",
  licence: "PDL-1.0",
  attribution: "出典：地理院タイル（全国最新写真（シームレス）） https://maps.gsi.go.jp/development/ichiran.html を加工して作成 (draped on terrain by CommandAGI)",
  terms: "GSI content terms (revised 2025-11-20) under PDL 1.0: copy, transmit, adapt and use commercially with the source named and the edit and its author stated; category 2 tiles need no application; compatible with CC BY 4.0",
  dailyLimit: 10_000,
  maxAgeS: YEAR_S,
  tilePx: 256,
});

/**
 * The Hong Kong Lands Department's Imagery Map API: its aerial photographs of the HKSAR (0.2 to 0.25 m orthophotos; at
 * zoom 19 a 256 px tile is 0.28 m a pixel), 256 px XYZ tiles in Web Mercator (the `WGS84` grid), no key. Outside the
 * HKSAR the same service fills with Landsat (30 m), which is not used: a tile wears it only when its four corners are in
 * the HKSAR ring (`NATIONAL_COVERAGE`). Terms read 2026-11-06 (docs/research/matrix-photoreal.md § Hong Kong): the CSDI
 * Portal's Terms of Use let anyone "browse, download, distribute, reproduce … the Data for both commercial and
 * non-commercial purposes on a free-of-charge basis", the Government and the CSDI Portal named as the source; the API's
 * page asks for the Lands Department's logo on the map face and the notice "Aerial Photograph from Lands Department",
 * and that an application "shall not invoke the API with large amount of requests within a short period" (no number:
 * the daily limit here is our own, low). The tiles carry no photo date; the service names none.
 */
export const LANDSD_IMAGERY_SOURCE: GroundSource = Object.freeze({
  id: "landsd-imagery",
  layer: "imagery",
  name: "Hong Kong Lands Department Imagery Map (aerial photographs)",
  minZoom: 10,
  maxZoom: 19,
  ext: "jpg",
  contentType: "image/png",
  licence: "HK-CSDI-terms",
  attribution: "Aerial Photograph from Lands Department; source: HKSAR Government, CSDI Portal",
  terms:
    "CSDI Portal Terms of Use: browse, download, distribute and reproduce for commercial and non-commercial purposes free of charge, the Government and the CSDI Portal named as the source; the Lands Department's logo on the map face; no large amount of requests in a short period",
  dailyLimit: 3_000,
  maxAgeS: YEAR_S,
  tilePx: 256,
  logo: "https://api.portal.hkmapservice.gov.hk/content/landsd_logo-c.svg",
});

/**
 * The Hong Kong Lands Department's "Building" dataset (CSDI Portal, `landsd_rcd_1637211194312_35158`; the iB1000
 * building blocks): every block's footprint with `BaseHeight` and `TopHeight` in metres above the Hong Kong Principal
 * Datum and `Storeys`, a podium and each tower on it a block of their own. An ArcGIS FeatureServer layer that answers a
 * box in GeoJSON, at most 3,000 blocks a request (`landsdBuildingsUrl`: one zoom-16 tile's box, padded so a block under
 * a part that leaves the tile comes too). The fill reads it for the heights of the parts over the HKSAR
 * (./landsd-heights.ts). Terms (DATA.GOV.HK, the CSDI Portal's Terms of Use; docs/research/matrix-photoreal.md § Hong
 * Kong): browse, download, distribute, reproduce and print for commercial and non-commercial use free of charge, the
 * source identified. No rate is stated: the daily limit is our own.
 */
export const LANDSD_BUILDINGS_SOURCE: GroundSource = Object.freeze({
  id: "landsd-buildings",
  layer: "buildings",
  name: "Hong Kong Lands Department Building (CSDI Portal)",
  minZoom: 16,
  maxZoom: 16,
  ext: "json",
  contentType: "application/json",
  licence: "HK-CSDI-terms",
  attribution: "Building data © Lands Department, HKSAR Government, via CSDI Portal / DATA.GOV.HK",
  terms:
    "DATA.GOV.HK and CSDI Portal Terms of Use: browse, download, distribute, reproduce and print for commercial and non-commercial purposes free of charge, the Government and the CSDI Portal identified as the source",
  dailyLimit: 5_000,
  maxAgeS: MONTH_S,
});

const LANDSD_BUILDINGS_QUERY = "https://portal.csdi.gov.hk/server/rest/services/common/landsd_rcd_1637211194312_35158/FeatureServer/0/query";

/** One tile's box for the Building query: the tile padded by an eighth of a tile each side, [west, south, east, north]. */
export function landsdBuildingsBox(t: TileCoord): [number, number, number, number] {
  const [w, s, e, n] = tileLonLatBounds(t);
  const pw = (e - w) / 8, ph = (n - s) / 8;
  return [w - pw, s - ph, e + pw, n + ph];
}

const landsdQuery = (box: readonly number[], records: number) =>
  `${LANDSD_BUILDINGS_QUERY}?geometry=${box.map((v) => v.toFixed(7)).join(",")}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects` +
  `&outFields=BuildingID,BuildingBlockType,BaseHeight,TopHeight,Storeys&outSR=4326&geometryPrecision=7&resultRecordCount=${records}&f=geojson`;

/** The query for one tile's blocks: its padded box (`landsdBuildingsBox`), in WGS 84, as GeoJSON. */
export function landsdBuildingsUrl(t: TileCoord): string {
  return landsdQuery(landsdBuildingsBox(t), 3000);
}

/** Blocks of tiles are `LANDSD_BLOCK` tiles on a side, aligned to it; the one query for a block asks at most `LANDSD_BLOCK_RECORDS` blocks. */
export const LANDSD_BLOCK = 4;
export const LANDSD_BLOCK_RECORDS = 1500;

/** The tiles of the block of `size` x `size` tiles whose north-west tile is `origin`. */
export function landsdBlockTiles(origin: TileCoord, size: number): TileCoord[] {
  const out: TileCoord[] = [];
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) out.push({ z: origin.z, x: origin.x + dx, y: origin.y + dy });
  return out;
}

/** The block of `size` tiles (aligned to `size`) that holds tile `t`: its north-west tile. */
export function landsdBlockOrigin(t: TileCoord, size: number): TileCoord {
  return { z: t.z, x: t.x - (t.x % size), y: t.y - (t.y % size) };
}

/**
 * The one query for a block of tiles: the union of their padded boxes, so every block a single tile's query meets
 * is in it (`splitLandsdBlock` gives each tile back its own). It asks at most `LANDSD_BLOCK_RECORDS` blocks: a block
 * over a dense district fills the cap, is told so (`exceededTransferLimit`), and is asked again as four smaller ones.
 */
export function landsdBuildingsBlockUrl(origin: TileCoord, size: number): string {
  const boxes = landsdBlockTiles(origin, size).map(landsdBuildingsBox);
  return landsdQuery([Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))], LANDSD_BLOCK_RECORDS);
}

/**
 * The HKSAR as the Building dataset covers it: the imagery's ring (`NATIONAL_COVERAGE`) with its north edge along the
 * Shenzhen River, as the blocks reach the boundary (the dataset's extent is HK 1980 Grid 801625–863009 E,
 * 802048–846831 N). Good to a kilometre: a tile outside the land asks once and finds no block.
 */
export const LANDSD_BUILDINGS_COVERAGE: readonly [number, number][] = Object.freeze([
  [22.192, 113.825], [22.138, 113.898], [22.138, 114.298], [22.165, 114.334], [22.301, 114.407], [22.463, 114.444],
  [22.565, 114.444], [22.565, 114.23], [22.545, 114.15], [22.525, 114.08], [22.51, 114.03], [22.47, 113.95],
  [22.5, 113.88], [22.409, 113.861], [22.301, 113.825],
]);

/** Whether tile `t` meets the Building dataset's coverage: a corner or its centre inside the ring. */
export function landsdBuildingsCover(t: TileCoord): boolean {
  const [w, s, e, n] = tileLonLatBounds(t);
  const at: [number, number][] = [[s, w], [s, e], [n, w], [n, e], [(s + n) / 2, (w + e) / 2]];
  return at.some(([lat, lon]) => inRing(LANDSD_BUILDINGS_COVERAGE, lat, lon));
}

/**
 * IGN's BD ORTHO® 20 cm, metropolitan France and Corsica, from the Géoplateforme's WMS-Raster (layer
 * `ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO`; the layer `ORTHOIMAGERY.ORTHOPHOTOS` is not used, as it mixes other imagery
 * outside France). Licence Ouverte / Open Licence 2.0 (Etalab): reproduce, adapt, redistribute and use commercially,
 * naming the source and the date of the last update. The Géoplateforme answers at most 40 WMS-Raster requests a second
 * an address. Each département is flown every three years; IGN dates them in a table (2023 to 2026 in metropolitan
 * France on 2026-11-02), not per tile, so a tile's date is that range.
 */
export const IGN_BDORTHO_SOURCE: GroundSource = Object.freeze({
  id: "ign-bdortho",
  layer: "imagery",
  name: "IGN BD ORTHO® 20 cm (Institut national de l'information géographique et forestière)",
  minZoom: 10,
  maxZoom: 18,
  ext: "jpg",
  contentType: "image/jpeg",
  licence: "Etalab-2.0",
  attribution: "Imagery: IGN, BD ORTHO® (Licence Ouverte 2.0), dates of flights updated 2026-11-02",
  terms: "Licence Ouverte 2.0: reproduce, adapt, redistribute and exploit commercially, naming the source and the date of its last update; the Géoplateforme's WMS-Raster allows 40 requests a second an address",
  dailyLimit: 10_000,
  maxAgeS: YEAR_S,
  vintage: "2023/2026",
  vintageMethod: "BD ORTHO's flights by département, 2023 to 2026 in metropolitan France (IGN's table, updated 2026-11-02); this tile's département is not resolved",
});

/**
 * Beeldmateriaal Nederland's orthophoto of 2026 (8 cm), the whole Netherlands, from PDOK's WMS (layer `2026_orthoHR`;
 * the year's layer, not `Actueel_orthoHR`, so every tile has the year it names). CC BY 4.0 ("Naamsvermelding verplicht,
 * Beeldmateriaal.nl"; no conditions on access and use), read in the layer's metadata in the national georegister.
 */
export const PDOK_ORTHO_SOURCE: GroundSource = Object.freeze({
  id: "pdok-ortho-2026",
  layer: "imagery",
  name: "Beeldmateriaal Nederland Luchtfoto 2026 Ortho 8 cm (PDOK)",
  minZoom: 10,
  maxZoom: 18,
  ext: "jpg",
  contentType: "image/jpeg",
  licence: "CC-BY-4.0",
  attribution: "Imagery: Beeldmateriaal.nl, Luchtfoto 2026 (CC BY 4.0)",
  terms: "CC BY 4.0, attribution to Beeldmateriaal.nl required; no conditions on access and use",
  dailyLimit: 10_000,
  maxAgeS: YEAR_S,
  vintage: "2026",
  vintageMethod: "the year of PDOK's layer 2026_orthoHR",
});

/**
 * The Emilia-Romagna Region's own orthophoto of its 2023-24 flight (Ortofoto RER 2023-24 RGB, 20 cm), from the
 * region's WMS (an ArcGIS image service; layer `RER2023_24_RGB`, EPSG:3857 served). CC BY 4.0 in the region's catalogue
 * ("Nessuna limitazione all'accesso pubblico"); the region's licence page lets anyone modify it and make other
 * products "per qualsiasi scopo, anche per fini commerciali", the owner named, the licence linked and the changes said
 * (docs/research/matrix-photoreal.md § Italy). AGEA's orthophotos on the same portal are for institutional use only
 * and are not sources. The flight covers Piacenza's province and most of the region east of Parma, less the cities
 * flown on their own; only the Piacenza block has a ring yet (`NATIONAL_COVERAGE`). Its footprint index dates each
 * sheet (Piacenza's: 2024-12-21); a tile's sheet is not resolved, so its date is the flight's range. No rate limit is
 * published: the daily limit is our own.
 */
export const RER_ORTHO_SOURCE: GroundSource = Object.freeze({
  id: "rer-ortho-2023-24",
  layer: "imagery",
  name: "Ortofoto RER 2023-24 RGB 20 cm (Regione Emilia-Romagna)",
  minZoom: 12,
  maxZoom: 18,
  ext: "jpg",
  contentType: "image/jpeg",
  licence: "CC-BY-4.0",
  attribution: "Imagery: Ortofoto RER 2023-24 © Regione Emilia-Romagna, CC BY 4.0 (creativecommons.org/licenses/by/4.0), cut into map tiles",
  terms: "CC BY 4.0: modify, transform and use for any purpose, commercial too, naming the owner (Regione Emilia-Romagna), linking the licence and saying what was changed; no published rate limit",
  dailyLimit: 5_000,
  maxAgeS: YEAR_S,
  vintage: "2023/2024",
  vintageMethod: "the years of the 2023-24 flight (the footprint index dates each sheet: Piacenza's 2024-12-21); this tile's sheet is not resolved",
});

/** Pixels on an imagery tile's edge. 512 at zoom 17 is 0.47 m a pixel at 38°N, finer than NAIP's 0.6 m. */
export const IMAGERY_PX = 512;

/**
 * USGS 3DEP elevation (bare earth, 1 m where the 1 m DEM exists, coarser elsewhere), from The National Map's
 * 3DEPElevation image service as float32 TIFF. Public domain. One request is one tile at `DEP_PX` samples a side with a
 * sample ON each edge, so neighbouring tiles share their edge heights.
 */
export const DEP3_SOURCE: GroundSource = Object.freeze({
  id: "3dep",
  layer: "elevation",
  name: "USGS 3DEP elevation (The National Map)",
  minZoom: 14,
  maxZoom: 17,
  ext: "tif",
  contentType: "image/tiff",
  licence: "public-domain",
  attribution: "Elevation: USGS 3D Elevation Program",
  terms: "U.S. Government work, public domain: may be cached, derived from and served; credit asked, not required",
  dailyLimit: 10_000,
  maxAgeS: YEAR_S,
});

/** Samples on a 3DEP tile's edge: 257 at zoom 17 is 0.94 m apart at 38°N, the 1 m DEM's own spacing. */
export const DEP_PX = 257;

/**
 * A 3DEP tile's heights as the viewer reads them: the door's own code of `DEP3_SOURCE`'s float32 TIFF (./heights-code.ts:
 * centimetres, a predictor and a Rice code), about a fifth of the TIFF's bytes, every height within 0.5 cm of 3DEP's
 * float. The extension names the code (`hcm1`): a door that codes them another way answers under another extension, so
 * no cache serves one code to a reader of another. Its upstream requests are counted under `3dep`.
 */
export const DEP3_CM_SOURCE: GroundSource = Object.freeze({
  id: "3dep-cm",
  layer: "elevation",
  name: "USGS 3DEP elevation (The National Map), in centimetres",
  minZoom: 14,
  maxZoom: 17,
  ext: "hcm1",
  contentType: "application/vnd.commandagi.heights",
  licence: "public-domain",
  attribution: "Elevation: USGS 3D Elevation Program",
  terms: "U.S. Government work, public domain: may be cached, derived from and served; credit asked, not required",
  dailyLimit: Infinity,
  maxAgeS: YEAR_S,
});

/**
 * AWS Terrain Tiles (terrarium) as the viewer reads them: the door's code of each terrarium PNG (./heights-code.ts at
 * `TERRARIUM_STEP_M`, a decimetre: every height within 5 cm of the PNG's), about 0.4 of the PNG's bytes. The PNG's low
 * byte holds 1/256 m, finer than the data knows: zoom 10 to 15 are resampled from SRTM, NED and ETOPO1 at 1 to 30 m
 * accuracy. Its upstream requests are counted under `terrarium` (terrain-stream `TERRARIUM_SOURCE`, the door's
 * `/matrix/terrain/terrarium/…`), whose terms and credit it carries.
 */
export const TERRARIUM_DM_SOURCE: GroundSource = Object.freeze({
  id: "terrarium-dm",
  layer: "elevation",
  name: "AWS Terrain Tiles (terrarium), in decimetres",
  minZoom: 0,
  maxZoom: 15,
  ext: "hcm1",
  contentType: "application/vnd.commandagi.heights",
  licence: "open data, credit required (tilezen/joerd attribution)",
  attribution:
    "Terrain: Mapzen terrain tiles on AWS Open Data (SRTM, USGS NED, ETOPO1, GMTED, and the sources listed at github.com/tilezen/joerd/blob/master/docs/attribution.md)",
  terms: "AWS Registry of Open Data, key-less and free; attribution to the data sources is required; caching is allowed",
  dailyLimit: Infinity,
  maxAgeS: YEAR_S,
});

/** The step a terrarium tile's heights are coded at: a decimetre. */
export const TERRARIUM_STEP_M = 0.1;

/** The terms of every OSM layer: OSM's licence, Geofabrik's (the same), and the public Overpass instance's limit. */
const OSM_TERMS =
  "ODbL 1.0: cache, derive and serve with attribution; a shared derived database stays ODbL. Geofabrik's extracts are OSM's data under the same ODbL. The public Overpass instance asks for under 10,000 queries a day";

/**
 * OpenStreetMap buildings and building parts over one tile's bounds, as the Overpass API answers `buildingsQuery`:
 * from our own extract of Geofabrik's daily PBF where it is published (./osm-extract.ts, `osmExtractR2Key`), else from
 * the public Overpass instances in turn (`OVERPASS_INSTANCES`). ODbL 1.0: we may cache, derive and serve, with the
 * credit, and a database we derive and share stays ODbL. Each answer names who gave it and the data's date
 * (`OsmAnswerProvenance`).
 */
export const OSM_BUILDINGS_SOURCE: GroundSource = Object.freeze({
  id: "osm-buildings",
  layer: "buildings",
  name: "OpenStreetMap buildings (our Geofabrik extract, else the Overpass API)",
  minZoom: 16,
  maxZoom: 16,
  ext: "json",
  contentType: "application/json",
  licence: "ODbL-1.0",
  attribution: "© OpenStreetMap contributors",
  terms: OSM_TERMS,
  dailyLimit: 5_000,
  maxAgeS: MONTH_S,
});

/** The zoom of a buildings tile: about 480 m a side at 38°N, one Overpass query each. */
export const BUILDINGS_ZOOM = 16;
/**
 * How far a viewer draws buildings (m): round the point it looks at, and ahead of its eye within its view (the 3D viewer's
 * photorealGround). The doors' prefetch names the same tiles (region-prefetch.ts `prefetchAround`). Kowloon's shore across
 * Victoria Harbour is 5 to 8 km ahead of a ride along it, and stood there as a flat photo at 5 km (2026-11-07).
 */
export const BUILDINGS_ROUND_M = 2_500;
export const BUILDINGS_AHEAD_M = 9_000;

/**
 * OpenStreetMap's water (coastline, water areas, piers and breakwaters) and, from `STRUCTURES_ZOOM`, the structures
 * that stand above the ground (masts, towers, cranes, power lines, aerialways, bridges), over one tile's bounds and
 * `FEATURES_MARGIN` past them (`featuresBox`), as `featuresQuery` reads them: from our extract, else Overpass, as the
 * buildings. What the water mask and the trees' filter read (./water.ts). ODbL 1.0, as the buildings. Its budget
 * shares the public Overpass instance's 10,000 a day with the buildings'.
 */
export const OSM_FEATURES_SOURCE: GroundSource = Object.freeze({
  id: "osm-features",
  layer: "features",
  name: "OpenStreetMap water and structures (our Geofabrik extract, else the Overpass API)",
  minZoom: 10,
  maxZoom: 16,
  ext: "json",
  contentType: "application/json",
  licence: "ODbL-1.0",
  attribution: "© OpenStreetMap contributors",
  terms: OSM_TERMS,
  dailyLimit: 3_000,
  maxAgeS: MONTH_S,
});

/**
 * A features tile as a viewer's water masks read it (zoom 10 to 14, ground `waterFeaturesTile`): `OSM_FEATURES_SOURCE`'s
 * tile through the door, every way simplified to an eighth of the finest mask cell that reads it (./features-simplify.ts),
 * in the same Overpass JSON. A zoom-10 tile of the Bay keeps 16,000 of its 60,000 nodes. Made at each ask from the
 * features tile (the edge keeps it, R2 does not: the extract it is made from is published again). Its upstream
 * requests are counted under `osm-features`.
 */
export const OSM_WATER_SOURCE: GroundSource = Object.freeze({
  id: "osm-water",
  layer: "features",
  name: "OpenStreetMap water and piers, simplified to the water mask's cells",
  minZoom: 10,
  maxZoom: 14,
  ext: "json",
  contentType: "application/json",
  licence: "ODbL-1.0",
  attribution: "© OpenStreetMap contributors",
  terms: OSM_TERMS,
  dailyLimit: Infinity,
  maxAgeS: MONTH_S,
});

/**
 * OpenStreetMap's street lights over one tile: every `highway=street_lamp` node, and every road of a class
 * ./night-lights.ts places lamps on (`ROAD_LAMPS`) with its `lit` tag and whole geometry, as `lampsQuery` reads them:
 * from our extract, else Overpass, as the buildings. What `streetLamps` reads; the viewer draws them at night.
 */
export const OSM_LAMPS_SOURCE: GroundSource = Object.freeze({
  id: "osm-lamps",
  layer: "lights",
  name: "OpenStreetMap street lamps and lit roads (our Geofabrik extract, else the Overpass API)",
  minZoom: 15,
  maxZoom: 15,
  ext: "json",
  contentType: "application/json",
  licence: "ODbL-1.0",
  attribution: "© OpenStreetMap contributors",
  terms: OSM_TERMS,
  dailyLimit: 2_000,
  maxAgeS: MONTH_S,
});

/**
 * USGS 3DEP LiDAR point clouds on the AWS Registry of Open Data (`usgs-lidar-public`, Entwine Point Tiles in EPSG:3857).
 * Public domain. The door serves a dataset's `ept.json`, its hierarchy files and its LAZ nodes, unchanged.
 */
export const USGS_LIDAR_SOURCE: GroundSource = Object.freeze({
  id: "usgs-lidar",
  layer: "lidar",
  name: "USGS 3DEP LiDAR point clouds (AWS Open Data, Entwine Point Tiles)",
  minZoom: 0,
  maxZoom: 0,
  ext: "laz",
  contentType: "application/octet-stream",
  licence: "public-domain",
  attribution: "LiDAR: USGS 3D Elevation Program",
  terms: "U.S. Government work on the AWS Registry of Open Data, public domain: may be cached, derived from and served",
  dailyLimit: 50_000,
  maxAgeS: YEAR_S,
});

/**
 * Trees (`treesForTile`, ./canopy.ts): not an upstream but a product the door derives, cached like a tile. The LiDAR of
 * the newest 3DEP survey over the tile gives them (`usgs-lidar`, derived from measured points); where no survey has
 * points, Meta and WRI's canopy height model does (`canopy-height`, derived from a model's estimate); where that has
 * none, OpenStreetMap's woods and forests do (`osm-landcover`, synthetic trees). Each tile says which, with that
 * source's licence and credit (`TreesTile.provenance`); the licence and credit here are the first source's. The masks it
 * reads (`osm-buildings`, `osm-features`) are not trees' sources. Its upstream requests are counted under the sources it reads.
 */
export const TREES_SOURCE: GroundSource = Object.freeze({
  id: "trees",
  layer: "trees",
  name: "Trees: USGS 3DEP LiDAR, else Meta/WRI canopy height, else OpenStreetMap land cover",
  minZoom: 16,
  maxZoom: 16,
  ext: "json",
  contentType: "application/json",
  licence: "public-domain",
  attribution: "Trees: derived from USGS 3D Elevation Program LiDAR",
  terms: "derived here from public-domain points, or from CC BY 4.0 canopy heights (credited), or placed in ODbL woods (credited); the buildings, water and structures it masks are ODbL, which a mask does not carry",
  dailyLimit: Infinity,
  maxAgeS: YEAR_S,
});

/**
 * Meta and the World Resources Institute's High Resolution Canopy Height Maps (AWS Open Data,
 * `dataforgood-fb-data/forests/v1/alsgedi_global_v6_float/`): 1.19 m pixels of a machine-learning model's canopy height
 * over the whole land, one 65 536 px GeoTIFF per zoom-9 tile. CC BY 4.0 (read on https://registry.opendata.aws/
 * dataforgood-fb-forests/ 2026-11-03: "License https://creativecommons.org/licenses/by/4.0/"). A model's estimate from
 * Maxar imagery, not a measurement: the trees found in it are derived. Not a door file: the door reads the rows of a
 * tile by range (./canopy-height.ts), so this entry names the source for its budget and credit.
 */
export const CANOPY_HEIGHT_SOURCE: GroundSource = Object.freeze({
  id: "canopy-height",
  layer: "trees",
  name: "High Resolution Canopy Height Maps by WRI and Meta (AWS Open Data)",
  minZoom: 16,
  maxZoom: 16,
  ext: "tif",
  contentType: "image/tiff",
  licence: "CC-BY-4.0",
  attribution: "Canopy height: Meta and World Resources Institute (WRI), CC BY 4.0; source imagery © 2016 Maxar",
  terms: "CC BY 4.0: copy, adapt and serve with credit and a note of changes; the heights are a model's estimate",
  dailyLimit: 20_000,
  maxAgeS: YEAR_S,
});

/**
 * OpenStreetMap's woods, forests, orchards, parks and scrub (`natural=wood|scrub|heath`, `landuse=forest|orchard`, `leisure=park`)
 * and its single trees and tree rows (`natural=tree`, `natural=tree_row`; ./mapped-trees.ts),
 * over one tile's bounds with their whole geometry, as `landCoverQuery` reads them: from our extract, else Overpass,
 * as the buildings. ODbL 1.0, as the buildings. What `landCoverTrees` (./land-cover.ts) places synthetic trees in
 * where no LiDAR or canopy height gives any. Its budget is the public Overpass instance's, with the buildings' and the
 * features'.
 */
export const OSM_LANDCOVER_SOURCE: GroundSource = Object.freeze({
  id: "osm-landcover",
  layer: "trees",
  name: "OpenStreetMap woods, forests, orchards and parks (our Geofabrik extract, else the Overpass API)",
  minZoom: 16,
  maxZoom: 16,
  ext: "json",
  contentType: "application/json",
  licence: "ODbL-1.0",
  attribution: "© OpenStreetMap contributors",
  terms: OSM_TERMS,
  dailyLimit: 2_000,
  maxAgeS: MONTH_S,
});

/** The zoom of a trees tile: one canopy model a tile, about 480 m a side at 38°N. */
export const TREES_ZOOM = 16;

/**
 * Overture Maps' buildings over one tile: `{ release, tile, features }`, each feature with its geometry as WKB and its
 * `sources` (./building-fill.ts `OvertureAnswer`). The door reads a tile from the newest GeoParquet release by range
 * (./overture-parquet.ts; api-worker `data/overture-geoparquet.ts`): the row groups whose bbox statistics meet the
 * tile, then their rows. `scripts/workbench/matrix-overture-publish.mjs` can fill R2 ahead for a region, from the
 * reader the renders use. Overture's PMTiles were not chosen: they quantize the footprints (docs/research/
 * matrix-photoreal.md § buildings in the viewer). The daily limit counts requests to Overture's bucket: a release's
 * index costs about 660 (once), a tile 2 a row group it meets.
 */
export const OVERTURE_BUILDINGS_SOURCE: GroundSource = Object.freeze({
  id: "overture-buildings",
  layer: "buildings",
  name: "Overture Maps buildings (the GeoParquet release, read by range)",
  minZoom: 16,
  maxZoom: 16,
  ext: "json",
  contentType: "application/json",
  licence: "ODbL-1.0",
  attribution: "Overture Maps Foundation, overturemaps.org; each footprint's own dataset credited",
  terms: "ODbL 1.0 for the theme; each footprint's dataset has its own licence (Esri Community Maps and Google Open Buildings CC BY 4.0, Microsoft ML Buildings ODbL), credited per footprint",
  dailyLimit: 20_000,
  maxAgeS: MONTH_S,
});

/**
 * NASA Black Marble's night-time radiance (VNP46A2, one day's: `BLACK_MARBLE_DATE`) as NASA GIBS serves it, Web
 * Mercator PNG tiles to zoom 8 whose grey levels are radiance bins (./night-lights.ts `blackMarbleRadiance`). The
 * viewer draws it as the ground's light at night. Public: NASA data, no restriction on use, NASA acknowledged. A day's
 * tile never changes, so it is kept a year.
 */
export const BLACK_MARBLE_SOURCE: GroundSource = Object.freeze({
  id: BLACK_MARBLE.id,
  layer: "lights",
  name: BLACK_MARBLE.name,
  minZoom: 0,
  maxZoom: BLACK_MARBLE.maxZoom,
  ext: "jpg",
  contentType: "image/png",
  licence: "public-domain",
  attribution: BLACK_MARBLE.attribution,
  terms: BLACK_MARBLE.licence,
  dailyLimit: 5_000,
  maxAgeS: YEAR_S,
  vintage: BLACK_MARBLE.date,
  vintageMethod: "the day of VNP46A2 asked for (BLACK_MARBLE_DATE)",
  tilePx: 256,
});

/**
 * The buildings filled (./building-fill.ts `buildingsForTile`): not an upstream but a product the door derives from
 * `osm-buildings`, `overture-buildings`, `landsd-buildings` and `usgs-lidar`: OSM's footprints, Overture's where
 * OSM has none, the Lands Department's heights over the HKSAR, and the heights and roofs the LiDAR measures where no
 * tag gives them. Each footprint carries its own
 * source, licence and credit; the tile lists every credit it holds. Its upstream requests are counted under those
 * sources. A derived database of OSM's, so ODbL.
 */
export const BUILDINGS_SOURCE: GroundSource = Object.freeze({
  id: "buildings",
  layer: "buildings",
  name: "Buildings filled: OpenStreetMap, Overture Maps footprints, USGS 3DEP LiDAR heights and roofs, Hong Kong Lands Department heights",
  minZoom: 16,
  maxZoom: 16,
  ext: "json",
  contentType: "application/json",
  licence: "ODbL-1.0",
  attribution: "© OpenStreetMap contributors; Overture Maps Foundation; heights and roofs: derived from USGS 3D Elevation Program LiDAR; heights over Hong Kong: Building data © Lands Department, HKSAR Government, via CSDI Portal / DATA.GOV.HK",
  terms: "a derived database of ODbL data, shared under the ODbL with each footprint's credit (CC BY 4.0 footprints credited by name)",
  dailyLimit: Infinity,
  maxAgeS: MONTH_S,
});

/**
 * Captured places as Gaussian splats (./splats.ts): not an upstream but our own captures, each a folder of a
 * `capture.json` and its tiles' `.spz` files (gzipped, served as they are). A key is `<capture>/<file>`. Each capture names its own imagery's
 * licence and credit (`SplatCapture.provenance`), which `mayDrawCapture` checks before anything draws it; the licence
 * here is the gate's, not one capture's.
 */
export const SPLATS_SOURCE: GroundSource = Object.freeze({
  id: "splats",
  layer: "captures",
  name: "Captured places (Gaussian splats trained here)",
  minZoom: 0,
  maxZoom: 0,
  ext: "spz",
  contentType: "application/octet-stream",
  licence: "per capture (capture.json)",
  attribution: "per capture (capture.json)",
  terms: "each capture is trained only from imagery whose licence lets us adapt and serve it (CAPTURE_LICENCES, ./splats.ts)",
  dailyLimit: Infinity,
  maxAgeS: MONTH_S,
});

/**
 * A capture's folder name, and a file of it the door serves: its manifest, its tiles' splats, and its façade set
 * (`facades/facades.json` and one JPEG a building, named by its OSM or Overture id as the bake names it:
 * scripts/workbench/matrix-facades.mjs). Nothing else of the folder (its runs, its poses) is served, and no name holds
 * a `..` or a second folder.
 */
export const CAPTURE_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const CAPTURE_FILE = /^(capture\.json|\d{1,2}\/-?\d{1,5}_-?\d{1,5}\.spz|facades\/facades\.json|facades\/(way|relation)-\d{1,12}\.jpg|facades\/overture-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg)$/;

export const GROUND_SOURCES: readonly GroundSource[] = Object.freeze([
  NAIP_PC_SOURCE,
  NAIP_PC_ITEMS_SOURCE,
  NAIP_SOURCE,
  NAIP_FRAMES_SOURCE,
  EOX_SOURCE,
  SWISSIMAGE_SOURCE,
  SWISSIMAGE_FRAMES_SOURCE,
  GSI_SEAMLESS_SOURCE,
  LANDSD_IMAGERY_SOURCE,
  IGN_BDORTHO_SOURCE,
  PDOK_ORTHO_SOURCE,
  RER_ORTHO_SOURCE,
  DEP3_SOURCE,
  DEP3_CM_SOURCE,
  TERRARIUM_DM_SOURCE,
  OSM_BUILDINGS_SOURCE,
  OSM_FEATURES_SOURCE,
  OSM_WATER_SOURCE,
  USGS_LIDAR_SOURCE,
  CANOPY_HEIGHT_SOURCE,
  OSM_LANDCOVER_SOURCE,
  TREES_SOURCE,
  OVERTURE_BUILDINGS_SOURCE,
  LANDSD_BUILDINGS_SOURCE,
  BUILDINGS_SOURCE,
  SPLATS_SOURCE,
  BLACK_MARBLE_SOURCE,
  OSM_LAMPS_SOURCE,
]);

export function groundSource(id: string): GroundSource | undefined {
  return GROUND_SOURCES.find((s) => s.id === id);
}

/** The provenance of a source's own observations. */
export function observed(source: GroundSource, date?: string): GroundProvenance {
  return { kind: "observed", source: source.name, licence: source.licence, attribution: source.attribution, ...(date ? { date } : {}) };
}

/**
 * The media type of the bytes a door serves for `source`: an image service answers the format it chooses (EOX's WMS
 * sends a PNG where its renderer will not make a JPEG), and the file is stored as it came, so the type is read from
 * the bytes' signature.
 */
export function fileContentType(source: GroundSource, bytes: Uint8Array): string {
  if (source.ext === "jpg" && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  // A capture's files are of three kinds: its JSON (a manifest, a façade set), its façades' JPEGs and its tiles' gzip.
  if (source.id === SPLATS_SOURCE.id && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (source.id === SPLATS_SOURCE.id && bytes[0] === 0x7b) return "application/json";
  return source.contentType;
}

// ── which imagery a place has ───────────────────────────────────────────────────────────────────────────────────

/**
 * Where NAIP flies, coarsely, as [lat, lon] rings: the conterminous United States (its border and coasts, the coasts
 * a little seaward), Hawaii and Puerto Rico. Alaska's NAIP is partial and is left to EOX. The ring is good to tens of
 * kilometres at the borders; the catalog settles a tile (`naipFrame`): a tile this says is NAIP's and the catalog does
 * not date has EOX's image.
 */
export const NAIP_COVERAGE: readonly (readonly [number, number][])[] = Object.freeze([
  [
    [48.5, -124.9], [49.0, -123.3], [49.0, -95.1], [48.7, -94.6], [48.0, -89.6], [47.5, -88.0], [46.6, -84.4], [45.9, -83.4],
    [43.6, -82.4], [42.6, -82.4], [41.7, -83.4], [42.8, -79.0], [43.6, -79.1], [45.0, -76.8], [45.0, -71.5], [47.4, -69.2],
    [47.3, -68.3], [45.6, -67.4], [44.6, -66.8], [43.4, -69.6], [42.0, -70.0], [41.0, -69.8], [40.4, -73.6], [38.9, -74.7],
    [37.0, -75.5], [35.2, -75.3], [33.7, -77.7], [32.0, -80.6], [30.3, -81.1], [28.5, -80.4], [25.0, -80.3], [25.0, -81.3],
    [26.8, -82.3], [29.0, -83.0], [29.8, -84.0], [29.7, -85.3], [30.2, -87.5], [30.1, -89.3], [29.0, -89.2], [29.5, -91.5],
    [29.4, -93.8], [28.0, -96.5], [26.0, -97.1], [25.9, -97.4], [27.5, -99.5], [29.0, -100.9], [29.8, -102.7], [29.0, -103.1],
    [30.0, -104.7], [31.8, -106.5], [31.8, -108.2], [31.3, -108.2], [31.3, -111.1], [32.5, -114.8], [32.5, -117.1],
    [34.0, -120.6], [34.5, -120.7], [36.5, -122.0], [38.0, -123.1], [40.4, -124.6], [42.0, -124.7], [46.2, -124.2],
  ],
  [[22.4, -160.4], [22.4, -154.7], [18.8, -154.7], [18.8, -160.4]],
  [[18.6, -67.4], [18.6, -65.2], [17.8, -65.2], [17.8, -67.4]],
]);

/** The first zoom whose heights are 3DEP's where 3DEP covers the tile; coarser tiles, and tiles outside it, are the terrain tiles'. */
export const DEP3_FROM_ZOOM = 16;

/**
 * Whether 3DEP holds the heights of all of tile `t`: its four corners inside NAIP's rings (the conterminous United
 * States, Hawaii and Puerto Rico, all in 3DEP; Alaska is left to the terrain tiles). Outside the United States the
 * 3DEP service answers zeros, not no-data: a ride over Hong Kong drew 105 tiles as a plane at 0 m, its hills cut off
 * under the camera and the tiles' skirts standing along the shore (2026-11-07).
 */
const DEP3_COVERS = new Map<string, boolean>();
const BATHYMETRY_COVERS = new Map<string, boolean>();
const IMAGERY_SOURCE = new Map<string, GroundSource>();

export function dep3Covers(t: TileCoord): boolean {
  return keptPerTile(DEP3_COVERS, t, () => {
    const [w, s, e, n] = tileLonLatBounds(t);
    const corners: [number, number][] = [[s, w], [s, e], [n, w], [n, e]];
    return corners.every(([lat, lon]) => NAIP_COVERAGE.some((r) => inRing(r, lat, lon)));
  });
}

/**
 * A tile's answer from the coverage rings, kept: the rings never change, and the viewer asks the same tiles every
 * selection (each drawn tile's photo, its heights, its water). Read anew each time, the rings' tests were 6 % of a
 * phone's main thread while the camera moved (2026-11-13, docs/research/matrix-performance.md).
 */
function keptPerTile<T>(kept: Map<string, T>, t: TileCoord, answer: () => T): T {
  const k = `${t.z}/${t.x}/${t.y}`;
  const had = kept.get(k);
  if (had !== undefined) return had;
  if (kept.size >= KEPT_TILES) kept.clear();
  const got = answer();
  kept.set(k, got);
  return got;
}
const KEPT_TILES = 16_384;

/**
 * Whether the terrain tiles can hold the sea floor under tile `t`: Terrarium carries the bed of a harbour or a bay only
 * where NOAA's bathymetry is among its sources, in the United States (NAIP's rings; a corner inside is enough, as a
 * shore tile's water lies off it). Elsewhere a DEM flattens the sea to its datum with noise, and shore tiles of Victoria
 * Harbour passed `floorMeasured` on that noise and drew as mud (2026-11-07).
 */
export function bathymetryCovers(t: TileCoord): boolean {
  return keptPerTile(BATHYMETRY_COVERS, t, () => {
    const [w, s, e, n] = tileLonLatBounds(t);
    const corners: [number, number][] = [[s, w], [s, e], [n, w], [n, e]];
    return corners.some(([lat, lon]) => NAIP_COVERAGE.some((r) => inRing(r, lat, lon)));
  });
}

function inRing(ring: readonly [number, number][], lat: number, lon: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i]!, [yj, xj] = ring[j]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Where each national programme has pictures, as [lat, lon] rings drawn on or a little inside its border and coast
 * (by hand, good to a few kilometres). A tile wears the programme only when all four corners are inside, so a tile
 * across a border or a coast goes to EOX: inside means covered, never a white or missing part. Lakes and bays inside a
 * ring are covered (the mosaics hold them); Japan's rings stay inside its coasts, as GSI has no picture of the open sea.
 * Order is the order of the choice: where two rings meet (Geneva), the first wins.
 */
export const NATIONAL_COVERAGE: readonly { source: GroundSource; rings: readonly (readonly [number, number][])[] }[] = Object.freeze([
  {
    // The HKSAR: the hull of the Lands Department's 192 orthophoto sheets (TDOP 2025's index), its north edge cut south
    // of the Shenzhen River, where the service draws Landsat.
    source: LANDSD_IMAGERY_SOURCE,
    rings: [[
      [22.192, 113.825], [22.138, 113.898], [22.138, 114.298], [22.165, 114.334], [22.301, 114.407], [22.463, 114.444],
      [22.56, 114.444], [22.56, 114.23], [22.5, 114.2], [22.5, 113.88], [22.409, 113.861], [22.301, 113.825],
    ]],
  },
  {
    // Switzerland and Liechtenstein (SWISSIMAGE covers both).
    source: SWISSIMAGE_SOURCE,
    rings: [[
      [47.56, 7.59], [47.59, 7.69], [47.56, 8.20], [47.60, 8.45], [47.78, 8.60], [47.66, 8.88], [47.65, 9.17], [47.48, 9.55],
      [47.27, 9.60], [47.05, 9.62], [47.05, 9.87], [46.92, 10.10], [46.95, 10.47], [46.63, 10.48], [46.53, 10.13], [46.27, 10.12],
      [46.33, 9.95], [46.36, 9.53], [46.48, 9.38], [46.30, 9.27], [46.08, 9.10], [45.83, 9.03], [45.94, 8.90], [46.10, 8.70],
      [46.22, 8.43], [46.30, 8.30], [46.22, 8.10], [46.10, 8.10], [45.99, 7.98], [45.94, 7.87], [45.98, 7.66], [45.93, 7.55],
      [45.87, 7.18], [46.03, 7.03], [46.14, 6.88], [46.40, 6.80], [46.45, 6.55], [46.40, 6.30], [46.30, 6.24],
      [46.20, 6.28], [46.14, 6.15], [46.15, 5.97], [46.29, 6.00],
      [46.60, 6.16], [46.92, 6.44], [47.08, 6.75], [47.36, 6.97], [47.50, 7.15], [47.49, 7.50],
    ]],
  },
  {
    // The Netherlands' land and inland waters (the Wadden islands and the outer Zeeland coast are left to EOX).
    source: PDOK_ORTHO_SOURCE,
    rings: [[
      [51.37, 3.90], [51.45, 4.40], [51.45, 5.00], [51.25, 5.50], [51.15, 5.82], [50.92, 5.64], [50.76, 5.66], [50.77, 5.98], [51.05, 6.10],
      [51.50, 6.15], [51.85, 5.98], [51.85, 6.70], [52.10, 6.72], [52.45, 6.98], [52.65, 7.03], [53.20, 7.18], [53.38, 6.80],
      [53.40, 6.20], [53.33, 5.50], [53.05, 5.35], [52.95, 4.78], [52.50, 4.60], [52.10, 4.30], [51.95, 4.05], [51.75, 3.85],
    ]],
  },
  {
    // Emilia-Romagna's 2023-24 flight over Piacenza's province: traced from the region's WMS itself (the whole region
    // asked at 147 m a pixel, black where nothing was flown, shrunk 1.5 km inside what was), every point within it
    // flown. The flight's eastern block has holes where cities were flown on their own and is left to EOX
    // (docs/next/matrix-photoreal.md).
    source: RER_ORTHO_SOURCE,
    rings: [[
      [45.024, 9.331], [45.024, 9.376], [45.052, 9.42], [45.078, 9.465], [45.067, 9.509], [45.067, 9.553], [45.069, 9.598],
      [45.057, 9.642], [45.045, 9.687], [45.045, 9.731], [45.053, 9.775], [45.048, 9.82], [45.048, 9.864], [45.062, 9.909],
      [45.105, 9.953], [45.036, 9.997], [45.016, 10.042], [45.008, 10.086], [45.008, 10.131], [45.018, 10.175],
      [44.803, 10.131], [44.758, 10.086], [44.773, 10.042], [44.788, 9.997], [44.799, 9.953], [44.811, 9.909], [44.821, 9.864],
      [44.833, 9.82], [44.843, 9.775], [44.855, 9.731], [44.866, 9.687], [44.876, 9.642], [44.888, 9.598], [44.898, 9.553],
      [44.91, 9.509], [44.921, 9.465], [44.931, 9.42], [45.002, 9.376], [45.002, 9.331],
    ]],
  },
  {
    // Metropolitan France and Corsica.
    source: IGN_BDORTHO_SOURCE,
    rings: [
      [
        [51.00, 2.40], [50.70, 3.15], [50.25, 4.10], [49.95, 4.80], [49.55, 5.80], [49.45, 6.40], [49.10, 7.50], [48.95, 8.10],
        [48.60, 7.80], [48.00, 7.55], [47.62, 7.50], [47.49, 7.15], [47.34, 6.95], [47.05, 6.68], [46.88, 6.40], [46.58, 6.10],
        [46.26, 5.95], [46.12, 6.05], [46.13, 6.20], [46.20, 6.32], [46.29, 6.27], [46.33, 6.30], [46.37, 6.45],
        [46.38, 6.75], [46.12, 6.85], [45.86, 6.95], [45.62, 7.00], [45.10, 6.70],
        [44.85, 6.90], [44.40, 6.90], [44.10, 7.60], [43.78, 7.50], [43.60, 7.05], [43.30, 6.50], [43.20, 5.90], [43.21, 5.55], [43.28, 5.39], [43.37, 5.30],
        [43.48, 4.60], [43.58, 3.90], [43.33, 3.30], [42.90, 3.00], [42.50, 3.10], [42.45, 2.50], [42.65, 1.80], [42.75, 1.00],
        [42.85, 0.00], [43.00, -0.80], [43.30, -1.50], [43.50, -1.42], [44.60, -1.18], [45.60, -1.10], [46.20, -1.12], [46.80, -2.00],
        [47.30, -2.40], [47.65, -3.30], [47.95, -4.30], [48.38, -4.58], [48.70, -4.00], [48.75, -3.00], [48.60, -2.00], [48.65, -1.50],
        [49.60, -1.60], [49.62, -1.30], [49.30, -0.90], [49.35, 0.10], [49.70, 0.30], [50.00, 1.40], [50.40, 1.60], [50.90, 1.70],
      ],
      [[42.95, 9.40], [42.60, 9.45], [41.90, 9.40], [41.42, 9.20], [41.62, 8.82], [42.00, 8.70], [42.40, 8.62], [42.62, 9.00]],
    ],
  },
  {
    // Japan's four main islands, inside their coasts (Tokyo, Ise and Osaka bays left out of Honshu's ring).
    source: GSI_SEAMLESS_SOURCE,
    rings: [
      [
        [41.20, 140.40], [40.90, 141.20], [40.40, 141.40], [39.60, 141.80], [38.90, 141.50], [38.40, 141.00], [37.90, 140.90],
        [37.20, 140.90], [36.60, 140.60], [36.00, 140.50], [35.80, 140.30], [35.72, 139.90], [35.50, 139.60], [35.30, 139.55],
        [35.35, 139.30], [35.20, 139.10], [34.75, 138.95], [35.10, 138.80], [34.75, 138.20], [34.75, 137.60], [34.90, 137.20],
        [35.10, 136.90], [34.80, 136.50], [34.40, 136.60], [34.10, 136.10], [33.60, 135.85], [33.70, 135.50], [34.20, 135.30],
        [34.45, 135.38], [34.57, 135.48], [34.67, 135.46], [34.72, 135.28], [34.68, 135.05], [34.85, 134.50], [34.60, 134.00], [34.50, 133.50], [34.40, 133.00],
        [34.30, 132.50], [34.10, 132.00], [34.00, 131.50], [34.10, 131.00], [34.40, 131.50], [34.90, 132.30], [35.40, 132.90],
        [35.40, 133.60], [35.45, 134.50], [35.50, 135.20], [35.60, 135.80], [35.90, 136.10], [36.40, 136.50], [36.80, 136.80],
        [36.80, 137.30], [37.00, 138.00], [37.35, 138.60], [37.90, 139.07], [38.20, 139.50], [38.90, 139.90], [39.50, 140.10], [40.00, 140.00],
        [40.50, 140.10], [41.00, 140.30],
      ],
      [
        [33.90, 130.90], [33.85, 130.70], [33.62, 130.42], [33.57, 130.32], [33.47, 130.05], [33.28, 130.25], [33.20, 130.45],
        [33.10, 130.55], [32.60, 130.70], [32.00, 130.40], [31.58, 130.53],
        [31.72, 130.58], [31.80, 130.68], [31.70, 130.80], [31.40, 130.88], [31.50, 131.30], [32.00, 131.40], [32.60, 131.60], [33.00, 131.80], [33.50, 131.60],
        [33.60, 131.20], [33.85, 131.00],
      ],
      [
        [34.20, 133.60], [34.25, 134.40], [33.95, 134.60], [33.70, 134.40], [33.35, 134.10], [33.50, 133.60], [33.35, 133.10],
        [32.85, 132.95], [33.20, 132.50], [33.65, 132.65], [33.84, 132.72], [33.95, 132.95],
      ],
      [
        [42.00, 140.50], [42.60, 140.40], [43.10, 140.60], [43.20, 141.40], [43.90, 141.70], [44.80, 141.80], [45.30, 141.90],
        [44.90, 142.60], [44.30, 143.50], [43.90, 144.60], [43.40, 145.20], [43.10, 144.50], [42.95, 143.40], [42.40, 143.20],
        [42.50, 142.00], [42.50, 141.10], [41.85, 140.75],
      ],
    ],
  },
]);

/** The imagery source of a place: NAIP where it flies, else a national programme whose coverage holds it, else EOX. Pure. */
export function imagerySourceFor(latDeg: number, lonDeg: number): GroundSource {
  if (NAIP_COVERAGE.some((r) => inRing(r, latDeg, lonDeg))) return NAIP_PC_SOURCE;
  return NATIONAL_COVERAGE.find((c) => c.rings.some((r) => inRing(r, latDeg, lonDeg)))?.source ?? EOX_SOURCE;
}

/**
 * The imagery source of a tile: NAIP by its centre (the catalog settles a tile NAIP's coarse ring holds) from the
 * Planetary Computer, from zoom 11, where its tiler starts (a coarser tile, 30 km and more across, is EOX's: its 10 m
 * pixels are finer than the tile's), else the first national programme whose zooms include the tile's and whose
 * coverage holds all four of its corners, else EOX.
 */
export function imagerySourceForTile(t: TileCoord): GroundSource {
  return keptPerTile(IMAGERY_SOURCE, t, () => {
    const [w, s, e, n] = tileLonLatBounds(t);
    if (NAIP_COVERAGE.some((r) => inRing(r, (s + n) / 2, (w + e) / 2))) return t.z >= NAIP_PC_SOURCE.minZoom ? NAIP_PC_SOURCE : EOX_SOURCE;
    const corners: [number, number][] = [[s, w], [s, e], [n, w], [n, e]];
    const national = NATIONAL_COVERAGE.find(
      (c) => t.z >= c.source.minZoom && t.z <= c.source.maxZoom && corners.every(([lat, lon]) => c.rings.some((r) => inRing(r, lat, lon))),
    );
    return national?.source ?? EOX_SOURCE;
  });
}

/** The catalog that dates a source's tiles one by one (NAIP's frames, SWISSIMAGE's 1 km division), or null. */
export function imageryFramesSource(source: GroundSource): GroundSource | null {
  if (source.id === NAIP_PC_SOURCE.id) return NAIP_PC_ITEMS_SOURCE;
  if (source.id === NAIP_SOURCE.id) return NAIP_FRAMES_SOURCE;
  if (source.id === SWISSIMAGE_SOURCE.id) return SWISSIMAGE_FRAMES_SOURCE;
  return null;
}

/**
 * The source a viewer asks when a tile's own source does not answer it: The National Map's NAIP for the Planetary
 * Computer's (the same flights, slower), else none. Each keeps its own catalog, so a picture and its date always come
 * from one service.
 */
export function imageryFallback(source: GroundSource): GroundSource | null {
  return source.id === NAIP_PC_SOURCE.id ? NAIP_SOURCE : null;
}

/** NAIP from either service: a catalog that holds no flight over a tile gives it to EOX. */
export function isNaip(source: GroundSource): boolean {
  return source.id === NAIP_PC_SOURCE.id || source.id === NAIP_SOURCE.id;
}

/** The frame a source's catalog answer names (`naipFrame`, `naipItem`, `swissimageFrame`), or null. */
export function imageryFrame(source: GroundSource, answer: unknown): { date: string; name: string } | null {
  if (source.id === NAIP_PC_SOURCE.id || source.id === NAIP_PC_ITEMS_SOURCE.id) return naipItem(answer);
  if (source.id === NAIP_SOURCE.id || source.id === NAIP_FRAMES_SOURCE.id) return naipFrame(answer);
  if (source.id === SWISSIMAGE_SOURCE.id || source.id === SWISSIMAGE_FRAMES_SOURCE.id) return swissimageFrame(answer);
  return null;
}

/**
 * The provenance of a tile's imagery from its source: NAIP's and SWISSIMAGE's carry the date their catalog gave the
 * tile (`frame`), EOX's the year of the mosaic, PDOK's the year of its layer, IGN's the range of its flights (with how
 * it was read), GSI's none but the day GSI published the file (`published`, its `Last-Modified`). A date not known is
 * left out, never made up.
 */
export function imageryProvenance(source: GroundSource, frame?: { date: string } | null, published?: string): GroundProvenance {
  if (source.id === EOX_SOURCE.id) return observed(EOX_SOURCE, EOX_DATE);
  if (isNaip(source)) return observed(source, frame?.date);
  const date = frame?.date ?? source.vintage;
  return {
    ...observed(source, date),
    ...(source.vintageMethod && !frame?.date && source.vintage ? { method: source.vintageMethod } : {}),
    ...(published ? { published } : {}),
  };
}

/**
 * The credit lines of the imagery a picture draws: one line for each source whose tiles are drawn, read from the tiles'
 * own provenance (never from the place's expected source), in the order of first use. A public-domain source is named
 * too: a credit asked, not required, is still the truth of what is drawn.
 */
export function imageryCreditLines(drawn: readonly Pick<GroundProvenance, "attribution">[]): string[] {
  return [...new Set(drawn.map((p) => p.attribution))];
}

/** When a view's imagery was taken, from its drawn tiles' provenance (`imageryDates`). */
export interface ImageryDates {
  /** Each source and date drawn, with its tiles, oldest first; a tile with no date is under `undated`. */
  dated: Array<{ source: string; date: string; tiles: number }>;
  /** Tiles whose source dates no tile (GSI: only the day it published the file) or whose catalog did not answer. */
  undated: Array<{ source: string; published?: string; tiles: number }>;
  oldest?: string;
  newest?: string;
  /** More than one date is drawn (two flights, two sources, a range): the view is not one moment's picture. */
  mixed: boolean;
  /** One line that names it: "imagery of 2022-05-19", "mixed dates: 2016 to 2022-05-19 (2 dates)", then the undated tiles. */
  note: string;
}

/**
 * The dates of the imagery a view draws, one row per source and date. The view is MIXED when two dates are drawn, or one
 * date is a range (IGN's `2023/2026`): the ground is then a patchwork of pictures taken at different times. A tile whose
 * date is not known is counted apart, never given another tile's date.
 */
export function imageryDates(drawn: readonly Pick<GroundProvenance, "source" | "date" | "published">[]): ImageryDates {
  const dated = new Map<string, ImageryDates["dated"][number]>();
  const undated = new Map<string, ImageryDates["undated"][number]>();
  for (const p of drawn) {
    if (p.date) {
      const k = `${p.source}\n${p.date}`;
      const row = dated.get(k) ?? { source: p.source, date: p.date, tiles: 0 };
      row.tiles++;
      dated.set(k, row);
    } else {
      const k = `${p.source}\n${p.published ?? ""}`;
      const row = undated.get(k) ?? { source: p.source, ...(p.published ? { published: p.published } : {}), tiles: 0 };
      row.tiles++;
      undated.set(k, row);
    }
  }
  const rows = [...dated.values()].sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source));
  // A range's ends are its own dates: "2023/2026" is from 2023 to 2026.
  const ends = rows.flatMap((r) => r.date.split("/")).sort();
  const dates = new Set(rows.map((r) => r.date));
  const mixed = dates.size > 1 || rows.some((r) => r.date.includes("/"));
  const oldest = ends[0], newest = ends.at(-1);
  const left = [...undated.values()];
  const undatedNote = left.length
    ? `${left.reduce((s, r) => s + r.tiles, 0)} tile${left.reduce((s, r) => s + r.tiles, 0) === 1 ? "" : "s"} undated (${left.map((r) => `${r.source}${r.published ? `, published ${r.published}` : ""}`).join("; ")})`
    : "";
  const datedNote = !rows.length ? "" : mixed ? `mixed dates: ${oldest} to ${newest} (${dates.size > 1 ? `${dates.size} dates` : "one range"})` : `imagery of ${oldest}`;
  return {
    dated: rows,
    undated: left,
    ...(oldest ? { oldest, newest } : {}),
    mixed,
    note: [datedNote, undatedNote].filter(Boolean).join("; ") || "no imagery drawn",
  };
}

// ── upstream URLs ───────────────────────────────────────────────────────────────────────────────────────────────

const PC_STAC_SEARCH = "https://planetarycomputer.microsoft.com/api/stac/v1/search";
const PC_DATA = "https://planetarycomputer.microsoft.com/api/data/v1";
/** Where a mosaic tile URL names its registered search: `fetchGroundUpstream` puts the search's id there. */
const MOSAIC_SEARCH = "{naip-search}";
const NAIP_EXPORT = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage";
const NAIP_QUERY = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/query";
const EOX_WMS = "https://tiles.maps.eox.at/wms";
const SWISSTOPO_WMS = "https://wms.geo.admin.ch/";
const SWISSTOPO_IDENTIFY = "https://api3.geo.admin.ch/rest/services/all/MapServer/identify";
const GSI_TILES = "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto";
const IGN_WMS = "https://data.geopf.fr/wms-r/wms";
const PDOK_WMS = "https://service.pdok.nl/hwh/luchtfotorgb/wms/v1_0";
const RER_WMS = "https://servizigis.regione.emilia-romagna.it/wms/rer2023_24_rgb";
const DEP3_EXPORT = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage";
/**
 * The public Overpass instances the door asks in turn for a tile our extract does not hold; the first that answers
 * gives the tile (read on wiki.openstreetmap.org/wiki/Overpass_API § public instances, 2026-11-03): FOSSGIS's main
 * instance (under 10,000 queries and 1 GB a day, an identifying User-Agent), Private.coffee's (no rate limit; large
 * projects announced first) and VK Maps' (no limit stated). All three are global.
 */
export const OVERPASS_INSTANCES: readonly string[] = Object.freeze([
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]);
export const OVERPASS_INTERPRETER = OVERPASS_INSTANCES[0]!;
const LIDAR_BUCKET = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public";

const fixed = (v: number) => v.toFixed(3);

/** The NAIP image of a tile: its exact Web-Mercator bounds at IMAGERY_PX square. */
export function naipTileUrl(t: TileCoord): string {
  const b = tileMercatorBounds(t).map(fixed).join(",");
  return `${NAIP_EXPORT}?bbox=${b}&bboxSR=3857&imageSR=3857&size=${IMAGERY_PX},${IMAGERY_PX}&format=jpg&compressionQuality=85&f=image`;
}

/** The EOX Sentinel-2 cloudless (2016) image of a tile: its exact Web-Mercator bounds at IMAGERY_PX square. */
export function eoxTileUrl(t: TileCoord): string {
  const b = tileMercatorBounds(t).map(fixed).join(",");
  return `${EOX_WMS}?service=WMS&version=1.1.1&request=GetMap&layers=s2cloudless_3857&styles=&srs=EPSG:3857&bbox=${b}&width=${IMAGERY_PX}&height=${IMAGERY_PX}&format=image/jpeg`;
}

/** A WMS 1.3.0 GetMap of a tile's exact Web-Mercator bounds at IMAGERY_PX square, as JPEG (EPSG:3857 is x, y in 1.3.0). */
function wmsTileUrl(base: string, layer: string, t: TileCoord): string {
  const b = tileMercatorBounds(t).map(fixed).join(",");
  return `${base}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&STYLES=&CRS=EPSG:3857&BBOX=${b}&WIDTH=${IMAGERY_PX}&HEIGHT=${IMAGERY_PX}&FORMAT=image/jpeg`;
}

/** SWISSIMAGE (the product alone, no SPOT fill) of a tile, from the federal WMS. */
export function swissimageTileUrl(t: TileCoord): string {
  return wmsTileUrl(SWISSTOPO_WMS, "ch.swisstopo.swissimage-product", t);
}

/** The 1 km SWISSIMAGE tile at a tile's centre, with its flight year, from the federal API's `identify`. */
export function swissimageFramesUrl(t: TileCoord): string {
  const [w, s, e, n] = tileLonLatBounds(t);
  return (
    `${SWISSTOPO_IDENTIFY}?geometry=${((w + e) / 2).toFixed(6)},${((s + n) / 2).toFixed(6)}&geometryType=esriGeometryPoint&sr=4326` +
    `&layers=all:ch.swisstopo.images-swissimage-dop10.metadata&tolerance=0&returnGeometry=false&lang=en`
  );
}

/**
 * The SWISSIMAGE tile an `identify` answer names: its flight year (`datenstand`) and its name (the 1 km tile's
 * kilometre coordinates), or null when the answer holds none (outside SWISSIMAGE, or an error body).
 */
export function swissimageFrame(answer: unknown): { date: string; name: string } | null {
  const results = (answer as { results?: { id?: unknown; attributes?: { datenstand?: unknown } }[] } | null)?.results;
  if (!Array.isArray(results)) return null;
  for (const r of results) {
    const year = String(r?.attributes?.datenstand ?? "");
    if (/^\d{4}$/.test(year)) return { date: year, name: String(r.id ?? "") };
  }
  return null;
}

/** The Lands Department's imagery tile with the same z/x/y (256 px PNG). */
export function landsdImageryTileUrl(t: TileCoord): string {
  return `https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/imagery/WGS84/${t.z}/${t.x}/${t.y}.png`;
}

/** GSI's seamless photo tile with the same z/x/y (256 px). */
export function gsiSeamlessTileUrl(t: TileCoord): string {
  return `${GSI_TILES}/${t.z}/${t.x}/${t.y}.jpg`;
}

/** IGN's BD ORTHO of a tile, from the Géoplateforme's WMS-Raster. */
export function ignBdorthoTileUrl(t: TileCoord): string {
  return wmsTileUrl(IGN_WMS, "ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO", t);
}

/** Beeldmateriaal Nederland's 2026 orthophoto of a tile, from PDOK's WMS. */
export function pdokOrthoTileUrl(t: TileCoord): string {
  return wmsTileUrl(PDOK_WMS, "2026_orthoHR", t);
}

/** Emilia-Romagna's 2023-24 orthophoto of a tile, from the region's WMS. */
export function rerOrthoTileUrl(t: TileCoord): string {
  return wmsTileUrl(RER_WMS, "RER2023_24_RGB", t);
}

/**
 * The Planetary Computer's NAIP mosaic tile at the tile's own extent, `IMAGERY_PX` square (`@2x` of a 256 px tile),
 * once its search is registered (`naipMosaicSearch`).
 */
export function naipPcTileUrl(t: TileCoord, searchId: string = MOSAIC_SEARCH): string {
  return `${PC_DATA}/mosaic/${searchId}/tiles/WebMercatorQuad/${t.z}/${t.x}/${t.y}@2x?collection=naip&assets=image&asset_bidx=image%7C1%2C2%2C3&format=jpg`;
}

/** The registration of the mosaic `naipPcTileUrl` reads: every NAIP item, the newest flight first where items overlap. */
export const NAIP_MOSAIC_REGISTRATION = Object.freeze({
  url: `${PC_DATA}/mosaic/register`,
  body: JSON.stringify({
    "filter-lang": "cql2-json",
    filter: { op: "and", args: [{ op: "=", args: [{ property: "collection" }, "naip"] }] },
    sortby: [{ field: "datetime", direction: "desc" }],
  }),
});

/** The Planetary Computer's newest NAIP item at a tile's centre (the one its newest-first mosaic draws there). */
export function naipPcItemsUrl(t: TileCoord): string {
  const [w, s, e, n] = tileLonLatBounds(t);
  const point = JSON.stringify({ type: "Point", coordinates: [Number(((w + e) / 2).toFixed(6)), Number(((s + n) / 2).toFixed(6))] });
  return `${PC_STAC_SEARCH}?collections=naip&intersects=${encodeURIComponent(point)}&sortby=-datetime&limit=1&fields=id,properties.datetime,properties.start_datetime`;
}

/** The item a Planetary Computer STAC answer names: its date as an ISO day and its id. Null when it holds none. */
export function naipItem(answer: unknown): { date: string; name: string } | null {
  const f = (answer as { features?: { id?: unknown; properties?: { datetime?: unknown; start_datetime?: unknown } }[] } | null)?.features?.[0];
  const when = f?.properties?.datetime ?? f?.properties?.start_datetime;
  if (typeof when !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(when)) return null;
  return { date: when.slice(0, 10), name: String(f?.id ?? "") };
}

/** The NAIP catalog's dated frames at a tile's centre (the undated overview rows are left out by the query). */
export function naipFramesUrl(t: TileCoord): string {
  const [w, s, e, n] = tileLonLatBounds(t);
  return (
    `${NAIP_QUERY}?geometry=${((w + e) / 2).toFixed(6)},${((s + n) / 2).toFixed(6)}&geometryType=esriGeometryPoint&inSR=4326` +
    `&spatialRel=esriSpatialRelIntersects&where=${encodeURIComponent("acquisition_date IS NOT NULL")}&outFields=Name,acquisition_date&returnGeometry=false&f=json`
  );
}

/**
 * The frame a NAIP catalog answer names: the newest dated feature (the mosaic shows the newest flight where frames
 * overlap), its date as an ISO day (UTC) and its name. Null when the answer holds no dated feature (the tile is outside
 * NAIP) or is the service's error body.
 */
export function naipFrame(answer: unknown): { date: string; name: string } | null {
  const features = (answer as { features?: { attributes?: { Name?: unknown; acquisition_date?: unknown } }[] } | null)?.features;
  if (!Array.isArray(features)) return null;
  let best: { ms: number; name: string } | null = null;
  for (const f of features) {
    const ms = f?.attributes?.acquisition_date;
    if (typeof ms === "number" && Number.isFinite(ms) && (!best || ms > best.ms)) best = { ms, name: String(f.attributes?.Name ?? "") };
  }
  return best ? { date: new Date(best.ms).toISOString().slice(0, 10), name: best.name } : null;
}

/**
 * The 3DEP heights of a tile: DEP_PX × DEP_PX float32 samples, the first and last ON the tile's edges. An image's
 * pixel is sampled at its centre, so the requested box reaches half a sample past each edge.
 *
 * One more row is asked for than is used, south of the tile: the service's LZW TIFF of a tiled image whose last row
 * of 128-pixel tiles holds a single row writes that row as zeros (seen 2026-11-02, docs/research/matrix-photoreal.md).
 * `dep3Heights` drops the extra row.
 */
export function dep3TileUrl(t: TileCoord): string {
  const [minX, minY, maxX, maxY] = tileMercatorBounds(t);
  const step = (maxX - minX) / (DEP_PX - 1);
  const b = [minX - step / 2, minY - step * 1.5, maxX + step / 2, maxY + step / 2].map(fixed).join(",");
  return (
    `${DEP3_EXPORT}?bbox=${b}&bboxSR=3857&imageSR=3857&size=${DEP_PX},${DEP_PX + 1}&format=tiff&pixelType=F32` +
    `&interpolation=RSP_BilinearInterpolation&compression=LZW&noDataInterpretation=esriNoDataMatchAny&f=image`
  );
}

/** A 3DEP tile's DEP_PX × DEP_PX heights (m, rows from the north) from the raster `dep3TileUrl` returns. */
export function dep3Heights(r: { width: number; height: number; data: Float32Array }): Float32Array {
  if (r.width !== DEP_PX || r.height < DEP_PX) throw new Error(`a 3DEP tile is ${DEP_PX} samples a side, not ${r.width} × ${r.height}`);
  return r.data.slice(0, DEP_PX * DEP_PX);
}

/** The Overpass QL that reads a tile's buildings and building parts, with their nodes. */
export function buildingsQuery(t: TileCoord): string {
  const [w, s, e, n] = tileLonLatBounds(t);
  const bb = [s, w, n, e].map((v) => v.toFixed(6)).join(",");
  return (
    `[out:json][timeout:25];(way["building"](${bb});way["building:part"](${bb});` +
    `relation["building"]["type"="multipolygon"](${bb});relation["building:part"]["type"="multipolygon"](${bb}););` +
    `out body;>;out skel qt;`
  );
}

export function buildingsTileUrl(t: TileCoord): string {
  return `${OVERPASS_INTERPRETER}?data=${encodeURIComponent(buildingsQuery(t))}`;
}

/** A features query reads this share of a tile's width past each edge: what decides a cell near the edge (`waterMask`). */
export const FEATURES_MARGIN = 0.25;
/** From this zoom a features tile also holds the structures (a trees tile's zoom). Coarser tiles are water only. */
export const STRUCTURES_ZOOM = 16;

/** The box a features tile reads, in degrees [west, south, east, north]: the tile and `FEATURES_MARGIN` past each edge. */
export function featuresBox(t: TileCoord): [number, number, number, number] {
  const [minX, minY, maxX, maxY] = tileMercatorBounds(t);
  const m = (maxX - minX) * FEATURES_MARGIN;
  return [mercToLon(minX - m), mercToLat(minY - m), mercToLon(maxX + m), mercToLat(maxY + m)];
}

/** The Overpass QL of a tile's features: water and piers at every zoom, the structures from `STRUCTURES_ZOOM`. */
export function featuresQuery(t: TileCoord): string {
  const [w, s, e, n] = featuresBox(t);
  const bb = [s, w, n, e].map((v) => v.toFixed(6)).join(",");
  const water =
    `way["natural"="coastline"](${bb});way["natural"="water"](${bb});relation["natural"="water"](${bb});` +
    `way["waterway"="riverbank"](${bb});relation["waterway"="riverbank"](${bb});` +
    `way["landuse"~"^(reservoir|basin)$"](${bb});relation["landuse"~"^(reservoir|basin)$"](${bb});` +
    `way["man_made"~"^(pier|breakwater|groyne)$"](${bb});`;
  const structures =
    t.z >= STRUCTURES_ZOOM
      ? `node["man_made"~"^(mast|tower|communications_tower|flagpole|chimney|crane)$"](${bb});way["man_made"~"^(mast|tower|crane)$"](${bb});` +
        `node["power"="tower"](${bb});way["power"~"^(line|minor_line)$"](${bb});way["aerialway"](${bb});way["bridge"](${bb});way["man_made"="bridge"](${bb});`
      : "";
  return `[out:json][timeout:60];(${water}${structures});out body;>;out skel qt;`;
}

export function featuresTileUrl(t: TileCoord): string {
  return `${OVERPASS_INTERPRETER}?data=${encodeURIComponent(featuresQuery(t))}`;
}

/**
 * The Overpass QL of a tile's land cover: the woods, forests, orchards and parks that meet it, with their whole
 * geometry (`out geom`), so a ring is never cut at the tile's edge.
 */
export function landCoverQuery(t: TileCoord): string {
  const [w, s, e, n] = tileLonLatBounds(t);
  const bb = [s, w, n, e].map((v) => v.toFixed(6)).join(",");
  const tags = ['["natural"="wood"]', '["landuse"="forest"]', '["landuse"="orchard"]', '["leisure"="park"]', '["natural"="scrub"]', '["natural"="heath"]'];
  const parts = tags.flatMap((tag) => [`way${tag}(${bb});`, `relation${tag}["type"="multipolygon"](${bb});`]);
  // The trees OSM maps: single trees (nodes) and rows (lines), for ./mapped-trees.ts.
  parts.push(`node["natural"="tree"](${bb});`, `way["natural"="tree_row"](${bb});`);
  return `[out:json][timeout:25];(${parts.join("")});out geom;`;
}

/** The Overpass QL of a tile's street lights: mapped lamps, and the roads lamps are placed on (`out geom`). */
export function lampsQuery(t: TileCoord): string {
  const [w, s, e, n] = tileLonLatBounds(t);
  const bb = [s, w, n, e].map((v) => v.toFixed(6)).join(",");
  const classes = Object.keys(ROAD_LAMPS).join("|");
  return `[out:json][timeout:25];(node["highway"="street_lamp"](${bb});way["highway"~"^(${classes})$"](${bb}););out geom;`;
}

export function lampsTileUrl(t: TileCoord): string {
  return `${OVERPASS_INTERPRETER}?data=${encodeURIComponent(lampsQuery(t))}`;
}

export function landCoverTileUrl(t: TileCoord): string {
  return `${OVERPASS_INTERPRETER}?data=${encodeURIComponent(landCoverQuery(t))}`;
}

// ── OSM: our extract first, then the Overpass instances ─────────────────────────────────────────────────────────

/** The sources whose tiles are an Overpass answer: what our extract holds, and what falls back to Overpass. */
export const OSM_SOURCES: readonly GroundSource[] = Object.freeze([OSM_BUILDINGS_SOURCE, OSM_FEATURES_SOURCE, OSM_LANDCOVER_SOURCE, OSM_LAMPS_SOURCE]);

export function isOsmSource(source: GroundSource): boolean {
  return OSM_SOURCES.some((s) => s.id === source.id);
}

/** The Overpass QL of an OSM source's tile. */
export function osmQuery(source: GroundSource, t: TileCoord): string {
  if (source.id === OSM_BUILDINGS_SOURCE.id) return buildingsQuery(t);
  if (source.id === OSM_FEATURES_SOURCE.id) return featuresQuery(t);
  if (source.id === OSM_LANDCOVER_SOURCE.id) return landCoverQuery(t);
  if (source.id === OSM_LAMPS_SOURCE.id) return lampsQuery(t);
  throw new Error(`${source.id} is not an OSM source`);
}

/** The requests for an OSM tile, one an instance, in the order the door asks them (`OVERPASS_INSTANCES`). */
export function overpassUrls(source: GroundSource, key: string): string[] {
  const m = /^(\d{1,2})\/(\d{1,7})\/(\d{1,7})$/.exec(key);
  if (!m) return [];
  const q = encodeURIComponent(osmQuery(source, { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) }));
  return OVERPASS_INSTANCES.map((i) => `${i}?data=${q}`);
}

/**
 * Where an OSM tile of our extract lives in R2, for one environment (`scripts/workbench/matrix-osm-extract.mjs`
 * publishes it): `matrix-ground/osm-extract/<environment>/<source>/<z>/<x>/<y>.json`. Apart from the Overpass answers
 * the door keeps (`matrix-ground/<source>/…`), so a published extract is read first and never overwritten by them.
 */
export function osmExtractR2Key(environment: string, source: GroundSource, key: string): string {
  return `matrix-ground/osm-extract/${environment}/${source.id}/${key}.json`;
}

/**
 * Who gave an OSM tile, carried in the tile as `provenance` beside Overpass's own `elements`. `answeredBy` is
 * `extract` (ours: `extract` names the Geofabrik file, `date` is its replication timestamp, the state of OSM it holds)
 * or `overpass` (`instance` is the host of the interpreter that answered, `date` its `osm3s.timestamp_osm_base`).
 */
export interface OsmAnswerProvenance extends GroundProvenance {
  answeredBy: "extract" | "overpass";
  extract?: string;
  instance?: string;
}

export function osmAnswerProvenance(
  source: GroundSource,
  by: { answeredBy: "extract"; extract: string; date: string } | { answeredBy: "overpass"; instance: string; date?: string },
): OsmAnswerProvenance {
  return { ...observed(source, by.date), ...by };
}

/**
 * An Overpass answer with its provenance: the JSON as the instance sent it, with `provenance` added (a reader of
 * `elements` sees no change). Null when the bytes are not an Overpass JSON answer (a busy instance answers 200 with an
 * HTML or XML page) or the answer's `remark` reports a runtime error (a timeout or memory: a partial answer, not the tile).
 */
export function provenOverpassAnswer(source: GroundSource, instance: string, text: string): string | null {
  let answer: { elements?: unknown; osm3s?: { timestamp_osm_base?: string }; remark?: string };
  try {
    answer = JSON.parse(text);
  } catch {
    return null;
  }
  if (!answer || !Array.isArray(answer.elements) || (answer.remark ?? "").includes("runtime error")) return null;
  const date = answer.osm3s?.timestamp_osm_base;
  return JSON.stringify({ ...answer, provenance: osmAnswerProvenance(source, { answeredBy: "overpass", instance: new URL(instance).host, ...(date ? { date } : {}) }) });
}

/** A LiDAR dataset's name in the bucket: letters, numerals, underscores and hyphens (46 of its 2 283 names have one: `ARRA-CA_GoldenGate_2010`). */
export const LIDAR_DATASET = /^[A-Za-z0-9][A-Za-z0-9_-]{2,95}$/;
/** A file of a dataset the door serves: its metadata, a hierarchy page, or a node's points. */
export const LIDAR_FILE = /^(ept\.json|ept-hierarchy\/\d{1,2}-\d{1,6}-\d{1,6}-\d{1,6}\.json|ept-data\/\d{1,2}-\d{1,6}-\d{1,6}-\d{1,6}\.laz)$/;

export function lidarFileUrl(dataset: string, file: string): string {
  if (!LIDAR_DATASET.test(dataset) || !LIDAR_FILE.test(file)) throw new Error(`not a LiDAR file: ${dataset}/${file}`);
  return `${LIDAR_BUCKET}/${dataset}/${file}`;
}

/**
 * The request the door makes for `key` of `source`: `<z>/<x>/<y>` for tiles, `<dataset>/<file>` for LiDAR. Null for a
 * key the source does not publish (a zoom outside its range, a file name that is not one of its files).
 */
export function groundUpstreamUrl(source: GroundSource, key: string): string | null {
  if (source.id === USGS_LIDAR_SOURCE.id) {
    const slash = key.indexOf("/");
    const dataset = key.slice(0, slash), file = key.slice(slash + 1);
    return slash > 0 && LIDAR_DATASET.test(dataset) && LIDAR_FILE.test(file) ? lidarFileUrl(dataset, file) : null;
  }
  if (source.id === SPLATS_SOURCE.id) {
    const slash = key.indexOf("/");
    const capture = key.slice(0, slash), file = key.slice(slash + 1);
    // Ours: the door serves the capture's folder; there is nothing upstream to fetch.
    return slash > 0 && CAPTURE_ID.test(capture) && CAPTURE_FILE.test(file) ? `capture:splats/${key}` : null;
  }
  const m = /^(\d{1,2})\/(\d{1,7})\/(\d{1,7})$/.exec(key);
  if (!m) return null;
  const t = { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
  if (t.z < source.minZoom || t.z > source.maxZoom || t.x >= 2 ** t.z || t.y >= 2 ** t.z) return null;
  if (source.id === NAIP_PC_SOURCE.id) return naipPcTileUrl(t);
  if (source.id === NAIP_PC_ITEMS_SOURCE.id) return naipPcItemsUrl(t);
  if (source.id === NAIP_SOURCE.id) return naipTileUrl(t);
  if (source.id === NAIP_FRAMES_SOURCE.id) return naipFramesUrl(t);
  if (source.id === EOX_SOURCE.id) return eoxTileUrl(t);
  if (source.id === SWISSIMAGE_SOURCE.id) return swissimageTileUrl(t);
  if (source.id === SWISSIMAGE_FRAMES_SOURCE.id) return swissimageFramesUrl(t);
  if (source.id === GSI_SEAMLESS_SOURCE.id) return gsiSeamlessTileUrl(t);
  if (source.id === LANDSD_IMAGERY_SOURCE.id) return landsdImageryTileUrl(t);
  if (source.id === LANDSD_BUILDINGS_SOURCE.id) return landsdBuildingsUrl(t);
  if (source.id === BLACK_MARBLE_SOURCE.id) return blackMarbleTileUrl(t.z, t.x, t.y);
  if (source.id === IGN_BDORTHO_SOURCE.id) return ignBdorthoTileUrl(t);
  if (source.id === PDOK_ORTHO_SOURCE.id) return pdokOrthoTileUrl(t);
  if (source.id === RER_ORTHO_SOURCE.id) return rerOrthoTileUrl(t);
  if (source.id === DEP3_SOURCE.id) return dep3TileUrl(t);
  if (source.id === OSM_BUILDINGS_SOURCE.id) return buildingsTileUrl(t);
  if (source.id === OSM_FEATURES_SOURCE.id) return featuresTileUrl(t);
  if (source.id === OSM_LANDCOVER_SOURCE.id) return landCoverTileUrl(t);
  if (source.id === OSM_LAMPS_SOURCE.id) return lampsTileUrl(t);
  // A derived product has no upstream of its own: the door makes it.
  if (source.id === TREES_SOURCE.id) return `derived:trees/${key}`;
  if (source.id === DEP3_CM_SOURCE.id) return `derived:3dep-cm/${key}`;
  if (source.id === TERRARIUM_DM_SOURCE.id) return `derived:terrarium-dm/${key}`;
  if (source.id === OSM_WATER_SOURCE.id) return `derived:osm-water/${key}`;
  if (source.id === BUILDINGS_SOURCE.id) return `derived:buildings/${key}`;
  // Read by range from Overture's GeoParquet (the door's reader): no one file of a tile to fetch.
  if (source.id === OVERTURE_BUILDINGS_SOURCE.id) return `geoparquet:overture-buildings/${key}`;
  return null;
}

let naipSearch: Promise<string> | null = null;

/** The Planetary Computer's id of the NAIP mosaic, registered once per process (each registration gives a new id). */
async function naipMosaicSearch(doFetch: typeof fetch, init: RequestInit): Promise<string> {
  naipSearch ??= (async () => {
    const headers = { ...(init.headers as Record<string, string> | undefined), "content-type": "application/json" };
    const res = await doFetch(NAIP_MOSAIC_REGISTRATION.url, { ...init, method: "POST", headers, body: NAIP_MOSAIC_REGISTRATION.body });
    const id = res.ok ? ((await res.json()) as { searchid?: unknown }).searchid : undefined;
    if (typeof id !== "string" || !/^[\w.-]+$/.test(id)) throw new Error(`the Planetary Computer did not register the NAIP mosaic (HTTP ${res.status})`);
    return id;
  })();
  try {
    return await naipSearch;
  } catch (e) {
    naipSearch = null;
    throw e;
  }
}

/**
 * One file of a source from its upstream: `groundUpstreamUrl`'s request, with the Planetary Computer's mosaic search
 * registered first (and once again if the tiler no longer knows the id). Both doors fetch through this.
 */
export async function fetchGroundUpstream(source: GroundSource, key: string, doFetch: typeof fetch, init: RequestInit = {}): Promise<Response> {
  const url = groundUpstreamUrl(source, key);
  if (!url) throw new Error(`${source.id} has no file ${key}`);
  if (!url.includes(MOSAIC_SEARCH)) return doFetch(url, init);
  const ask = async () => doFetch(url.replace(MOSAIC_SEARCH, await naipMosaicSearch(doFetch, init)), init);
  const res = await ask();
  if (res.status !== 404) return res;
  naipSearch = null;
  return ask();
}

/** The door's path for a key: what a viewer asks its own origin for. */
export function groundDoorPath(source: GroundSource, key: string): string {
  return keyNamesAFile(source)
    ? `/platform/v1/matrix/ground/${source.id}/${key}`
    : `/platform/v1/matrix/ground/${source.id}/${key}.${source.ext}`;
}

/** The source and key a door path names, or null. The inverse of `groundDoorPath`. */
export function parseGroundDoorPath(pathname: string): { source: GroundSource; key: string } | null {
  const m = /^\/platform\/v1\/matrix\/ground\/([a-z0-9-]+)\/(.+)$/.exec(pathname);
  if (!m) return null;
  const source = groundSource(m[1]!);
  if (!source) return null;
  const key = keyNamesAFile(source) ? m[2]! : m[2]!.replace(new RegExp(`\\.${source.ext}$`), "");
  if (!keyNamesAFile(source) && key === m[2]) return null;
  return groundUpstreamUrl(source, key) ? { source, key } : null;
}

/** A LiDAR or capture key names a file of a folder, extension and all; a tile's key is `<z>/<x>/<y>`. */
function keyNamesAFile(source: GroundSource): boolean {
  return source.id === USGS_LIDAR_SOURCE.id || source.id === SPLATS_SOURCE.id;
}

// ── the daily budget, with each source's limit ──────────────────────────────────────────────────────────────────

/** Counts by `<source>@<day>`: what a stored budget keeps. */
export type BudgetCounts = Record<string, number>;

/**
 * Take one request from `sourceId`'s budget for `day` against `limit`: the counts after, and whether it was allowed.
 * A refused request is not counted. Days other than `day` are dropped, so the counts never grow past one day.
 */
export function takeDaily(counts: BudgetCounts, sourceId: string, day: string, limit: number): { ok: boolean; counts: BudgetCounts } {
  const k = `${sourceId}@${day}`;
  const kept: BudgetCounts = {};
  for (const [key, n] of Object.entries(counts)) if (key.endsWith(`@${day}`)) kept[key] = n;
  const used = kept[k] ?? 0;
  if (used >= limit) return { ok: false, counts: kept };
  kept[k] = used + 1;
  return { ok: true, counts: kept };
}

/**
 * Each source's daily limit: the ground sources' own, and the live-track readers' and the terrain tiles' (named
 * here so one table holds every upstream the Matrix reads). A source not in it has no declared limit.
 */
export const DAILY_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  ...Object.fromEntries(GROUND_SOURCES.map((s) => [s.id, s.dailyLimit])),
  terrarium: 50_000,
  // The live tracks' readers ask at most once per interval per view cell (docs/worlds-and-runs.md § live tracks).
  "adsblol-aircraft": 20_000,
  // CelesTrak regenerates GP data every 2 hours and asks for one download per update (its usage policy, read
  // 2026-11-06): 12 a day. The source is global, so one tail serves every viewer.
  "celestrak-satellites": 12,
});

/**
 * A budget held in memory with each source's limit (a host's, or one isolate's). A source with no limit counts and
 * allows; `counts()` says what was asked today.
 */
export function limitedSourceBudget(limits: Readonly<Record<string, number>> = DAILY_LIMITS): SourceBudget & { counts(): BudgetCounts } {
  let counts: BudgetCounts = {};
  return {
    take(sourceId, day) {
      const r = takeDaily(counts, sourceId, day, limits[sourceId] ?? Infinity);
      counts = r.counts;
      return r.ok;
    },
    counts: () => ({ ...counts }),
  };
}
