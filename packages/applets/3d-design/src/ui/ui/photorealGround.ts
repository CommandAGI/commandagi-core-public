/**
 * THE PHOTOREAL GROUND over the streamed terrain (docs/worlds-and-runs.md § the Matrix's photoreal ground): the
 * buildings filled at the platform (OSM's footprints, Overture's where OSM has none, LiDAR heights and fitted roofs
 * where no tag gives them), roofs textured with their own orthophoto; trees found in 3DEP
 * LiDAR or mapped by OSM, each drawn as a scanned tree model of its crown shape (./treeModels: Poly Haven's, CC0); and a physical sky and sun at the world's
 * place and instant, with the shadows and aerial perspective they make.
 *
 * What is observed and what is not, layer by layer, is written on the host as `data-ground` (JSON) and never blurred:
 *   - a roof's shape and a building's height are observed where tagged or measured by the LiDAR, derived from levels,
 *     an estimate or the LiDAR fit, else synthetic defaults (geo-core buildings.ts and building-fill.ts say which, per
 *     building); each footprint names its dataset, licence and credit, and the layer lists every credit it draws
 *     (the ODbL notice first); each wall wears its façade (./facadeMaterial: storeys, windows, glass that mirrors the
 *     sky), drawn from `building:material`, `building:colour` and `building:levels` where tagged, else by its use and
 *     height (geo-core facade-style.ts, which says which); a wall a placed capture's photos saw wears that photo
 *     (its façade set, ./facadePhotos: CC BY-SA 4.0 street photos, observed);
 *   - a tree's place and height are derived from measured LiDAR points where a 3DEP survey has them, else derived from
 *     Meta and WRI's canopy height estimate (CC BY 4.0), else synthetic inside OSM's mapped woods; each tile carries its
 *     source, date and kind (`TreesTile.provenance`), and a top whose returns do not fill a crown or
 *     that a mapped thing explains (water under it, a mast, a power line, a bridge) is no tree; its crown radius is an
 *     allometric rule; OSM's single trees are observed, its rows' and scrub's trees synthetic (each tuple's origin,
 *     counted per origin and per shape); its crown shape is OSM's leaf type or genus, else round (synthetic); its
 *     colour is the orthophoto's where that reads as vegetation (observed), else its shape's default (synthetic);
 *   - the water (./terrainLayer) is a mask from OSM and 3DEP (observed) at NOAA's mean sea level, with drawn waves;
 *   - the sun is computed from the georeference and the document's `environment.solar.instantUtc` (else this clock,
 *     and the stats say so); the sky, the sun's colour, the haze and the exposure are 3d-core atmosphere.ts's physical
 *     clear sky (Rayleigh, aerosol and ozone, with multiple scattering) of the document's air column
 *     (`environment.solar`'s aerosol, Ångström exponent and ozone; the standard column for what it does not say), with
 *     the low-sun fit atmosphere.ts carries (`LOW_SUN_SKY_FIT`: fitted to a photo, named in the stats);
 *   - at night (./nightLayer) the moon, the stars, the natural sky, Black Marble's lights on the ground and lit windows
 *     on the walls, each named observed, derived or synthetic in the stats' `sun.night`;
 *   - the clouds are the weather stream's cover for the hour (`worldObservations.cloudCoverFraction`: observed) drawn
 *     as a layer whose shape is synthetic (3d-core clouds.ts); with no cover the sky is clear and the stats say so;
 *   - a captured place is Gaussian splats the document declares (`<capture>`, ./splatCaptures: derived, never live,
 *     each capture's devices, date and licence listed under `captures` and its date and source shown beside the
 *     view); inside it the modelled buildings and trees are not drawn.
 *
 * Every file comes through the page's own origin (`/platform/v1/matrix/ground/…`, ./terrainLayer's door).
 */
import * as THREE from "three";
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import { enuToGeodetic, geodeticToEnu } from "@commandagi/geo-core/geodesy";
import { tileForGeodetic, type TileCoord } from "@commandagi/geo-core/terrain";
import { bboxAround } from "@commandagi/geo-core/wgs84";
import { tileCentre, tileKey } from "@commandagi/geo-core/terrain-stream";
import {
  BUILDINGS_SOURCE,
  BUILDINGS_AHEAD_M,
  BUILDINGS_ROUND_M,
  BUILDINGS_ZOOM,
  OSM_BUILDINGS_SOURCE,
  OSM_FEATURES_SOURCE,
  TREES_SOURCE,
  TREES_ZOOM,
  groundDoorPath,
  tileUv,
  type GroundProvenance,
  type ImageryDates,
} from "@commandagi/geo-core/ground-sources";
import { buildingMesh, lowestGround, osmBuildings, roofUnderDecks, seatParts, standingRoof, structures, type BuildingPart, type SeatedPart, type Vec2 } from "@commandagi/geo-core/buildings";
import type { TreesTile } from "@commandagi/geo-core/canopy";
import { crownColour, treesByShape, vegetationLike } from "./treeShapes";
import { TREE_MANIFEST_PATH, drawnRadius, leafTint, modelFor, type TreeModel } from "./treeModels";
import { TreeImpostors, impostorQuad } from "./treeImpostors";
import { GLOBAL as SHIPPED_GLOBAL } from "@commandagi/world/addresses.js";
import type { BuildingCredit, BuildingsTile } from "@commandagi/geo-core/building-fill";
import { solarPositionForGeoreference } from "@commandagi/3d-core/solar";
import { sunInstant } from "../model/sunInstant";
import {
  airColumnFromSolar,
  bandsToLinearSrgb,
  buildAtmosphere,
  groundIlluminanceXyz,
  hazeFit,
  skyEquirect,
  sunIrradiance,
  type AirColumn,
  type Atmosphere,
} from "@commandagi/3d-core/atmosphere";
import { equirectHorizontalIrradiance, type CloudCover } from "@commandagi/3d-core/clouds";
import { cloudScene, cloudVolumeProvenance, groundLightUnderClouds } from "@commandagi/3d-core/cloud-volume";
import { CloudPass } from "./cloudPass";
import { glowAir } from "@commandagi/3d-core/night-sky";
import { incidentMeterScale } from "@commandagi/3d-core/exposure";
import { xyzToLinearSrgb } from "@commandagi/3d-core/spectrum";
import type { EnvironmentSolar } from "@commandagi/3d-core/environment";
import type { TerrainLayer } from "./terrainLayer";
import { groundFetch } from "./groundConnections";
import { NightLayer, nightMeterLux } from "./nightLayer";
import { SunDisc } from "./sunDisc";
import { QualityGovernor } from "./qualitySteps";
import { WINDOW_RULES, windowClass } from "@commandagi/geo-core/night-lights";
import { memberPrism, type BridgeMember } from "@commandagi/geo-core/suspension-bridge";
import { BRIDGE_MODELS, type BridgeModel } from "@commandagi/geo-core/bridge-models";
import { NO_WEAR, defaultRoof, facadeStyle, parapet, plantFootprint, roofColour, roofPlant, towersOnPodiums } from "@commandagi/geo-core/facade-style";
import { FACADE_LIGHT, GROUND_REFLECTED_K, facadeWalls } from "./facadeMaterial";
import { photoVertexUvs } from "./facadePhotos";
import { CITY_K, FOOT_FRAGMENT, FOOT_REACH_M, FOOT_TEXEL_M, FOOT_VERTEX, footShare, footTerm, HAZE_COLOUR, OccluderIndex, SHADOW_NEAR_M, SHADOW_REACH_M, SHADOW_SIDES_PER_OCTAVE, SKY_RAY_DEG, SKY_REACH_M, SkyKeeper, cascadeSplits, cascadedLightsChunk, fitSunShadow, footOccluded, footQuad, hazeLobe, hazeUniforms, shadowNeed, sunHaze, wallSky, type FootUniforms, type KeptWall, type ShadowBox, type Sky } from "./cityLight";
import { SplatCaptures, type ReadRef } from "./splatCaptures";
import { screenTriangle, skyFromClip } from "./skyDome";
import { COMPENSATION_EV, adapt, lightsScale, meterGround, photoAlbedo, photoAsAlbedo, pictureToneGlsl, pictureToneGrey, type GroundMeterReading } from "./groundMeter";
import type { PlacedCaptureRef } from "@commandagi/geo-core/splats";

/**
 * How far from the point looked at trees are loaded (m), and how far ahead of the eye, in its view. The buildings' reach is
 * geo-core's (`BUILDINGS_ROUND_M`, `BUILDINGS_AHEAD_M`), the one the doors' prefetch fills ahead.
 */
const TREES_RANGE_M = 1_600;
const TREES_AHEAD_M = 2_000;
/** Street lamps at night (./nightLayer): zoom-15 tiles this far round the point looked at, and ahead of the eye. */
const LAMPS_RANGE_M = 2_000;
const LAMPS_AHEAD_M = 4_000;
/**
 * Buildings, and trees, each layer's tiles in flight, in the features' lane (./groundConnections, which runs a second only
 * while no photo waits). A moving camera keeps the ground busy: when this layer waited for it to be idle a ride showed
 * no building at all, and one at a time it drew 7 tiles of Hong Kong in minutes (docs/next/matrix-ride.md).
 */
const MAX_TILE_INFLIGHT = 2;
/**
 * Building tiles queued at once: their lane (./groundConnections) keeps its connection only while a building tile waits, so the queue is deeper than the lane. At 2 the lane emptied between selections and each freed
 * connection went to a photo (the harbour's towers stood at 175 s, 2026-11-07). A tile the platform is filling holds no
 * connection (the local host answers 202 and fills it, 32 at once: ./groundConnections `PENDING_HEADER`), so the queue
 * is deeper than the fills in parallel: at 8 the harbour's 220 tiles in view filled 8 at a time (2026-11-08, r1); at 24
 * with 12 fills all stood at 45.8 s, at 40 with 32 fills at 32.2 s and 36.4 s (r2 to r4).
 */
const MAX_BUILDING_TILES_QUEUED = 40;
/** A buildings tile a walker's ground asked for is held this long after its last ask (ms), as a selected one is. */
const ASKED_MS = 20_000;
/**
 * A buildings tile's file, kept for the page (every view of it) once read: the last this many tiles used. The walk opens
 * its own view of the place (the walk file), and that view asked each tile again and waited for it as for a new one; with
 * the photo, the captures and the mesh slices after it, the buildings round a walker downtown came 10 to 25 s after
 * landing, and the walker walked through them (2026-11-26).
 */
const FILES_KEPT = 160;
/** A tile a walker's ground asked for waits this long for its photo (its roofs, not seen from the street), not `PHOTO_WAIT_MS`. */
const PHOTO_WAIT_ASKED_MS = 1_500;
/** A building or tree file is let go this long after its request starts, and a failed tile is asked again after as long. */
const FEATURE_LET_GO_MS = 30_000;
/** A building or tree tile waits this long for the terrain's photo over it (its roofs and crowns read it), then goes without. */
const PHOTO_WAIT_MS = 8_000;
const SELECT_EVERY_MS = 400;
/** What a tile out of the view adds to its distance in the order tiles are asked: more than any range, so it goes last. */
const OUT_OF_VIEW_M = 100_000;
/** A building tile's meshes are built in slices of about this long, one slice a frame (`meshTurn`). */
const MESH_SLICE_MS = 6;
/** Recompute the sun (and its sky light) this often: a minute moves the sun a quarter of a degree. */
const SUN_EVERY_MS = 30_000;
/** The scene's light unit: a radiance of 1 is 1 kcd/m², an irradiance of 1 is 1 klx (the offline render's too). */
const LIGHT_UNIT = 1e-3;
/** The sky picture: equirectangular, Blender's layout (atmosphere.ts skyEquirect), small enough to build in a frame or two. */
const SKY_W = 128;
const SKY_H = 64;
/** The haze is fitted to the model along the camera's view at this distance (m), or at the ground it meets first. */
const HAZE_FIT_M = 20_000;
/**
 * The picture as a camera develops it (docs/research/matrix-photoreal.md § the viewer's picture): the exposure is the
 * light's (./groundMeter: the incident meter one stop up), brought down where the frame's brightest ground would clip,
 * adapted as an eye adapts, through ACES Filmic, and the haze the model's own. AgX keeps the ground but greys the sky
 * (110, 132, 158 at 20° up at the Golden Gate's noon).
 */
const HAZE_SCALE = 1;
/** Coarse bands and tables: the viewer rebuilds the sky picture every half minute on the main thread (about 30 ms). */
const ATMOSPHERE_TABLES = { bandNm: 40, scatteringSize: [24, 24] as [number, number], scatteringDirections: 32, scatteringSteps: 16 };
/** The curves a measure may develop the picture by (`setParts({ tone })`); ACES Filmic is the viewer's. */
/**
 * The picture's curve (./groundMeter `pictureToneGlsl`: ACES Filmic by day, the night's curve as the exposure opens)
 * is three's custom curve, written into its chunk once for the page. Where three's chunk is not the one this was
 * written against, the picture keeps ACES Filmic at every hour.
 */
const CUSTOM_TONE = "vec3 CustomToneMapping( vec3 color ) { return color; }";
const PICTURE_TONE = (() => {
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  if (chunk.includes("NIGHT_TONE")) return true;
  if (!chunk.includes(CUSTOM_TONE)) return false;
  THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(CUSTOM_TONE, `// NIGHT_TONE\n${pictureToneGlsl(LIGHT_UNIT)}`);
  return true;
})();
const TONE_CURVES = { aces: PICTURE_TONE ? THREE.CustomToneMapping : THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping, linear: THREE.LinearToneMapping } as const;
export type ToneCurve = keyof typeof TONE_CURVES;
/** The meter's reading: a small render of the ground, read back without waiting, this often. */
const METER_W = 64;
const METER_H = 36;
const METER_EVERY_MS = 500;
/** The brightest lit window the night draws (cd/m²): geo-core night-lights `WINDOW_RULES`. */
const LIT_WINDOW_CDM2 = Math.max(...Object.values(WINDOW_RULES).map((r) => r.litLuminanceCdM2));
/**
 * How far over the highlight the brightest lit window is let go (stops; by eye): a night photograph clips its windows
 * so that the streets under the lamps show. With the window held at the highlight the city was points of light on
 * black, no street to be seen (2026-11-24).
 */
const LIT_WINDOW_OVER_EV = 2;
const LIGHTS_SCALE = lightsScale(LIT_WINDOW_CDM2 / 2 ** LIT_WINDOW_OVER_EV);
/**
 * The sky in the view holds the exposure as a lit window does: the bright sky near the horizon ahead is let go this
 * many stops over the highlight and no more. By day the meter's aim is already under it. Toward a low sun the light on
 * the ground is a hundredth of the sky's, and the meter opened until the whole sky and the haze under it were one
 * orange-white (2026-11-24, `round-4/dusk-before.jpg`); a photograph of a sunset is exposed for its sky, and the
 * ground is dark under it.
 */
const SKY_OVER_EV = 1;
/**
 * The night's meter: the whole frame drawn small (the ground, the buildings, the trees, the bridges, the sky; not the
 * points of the lamps and the stars, which a small picture would swell), read back this often. The exposure opens
 * until the brightest `NIGHT_CLIP_SHARE` of it (a thousandth) would pass the highlight by `NIGHT_OVER_EV` stops, as an eye adapts to
 * what it looks at: a street of lit windows holds it down, a dark shore with a bridge far off lets it open. It never
 * goes further down than the lit windows' own rule (`LIGHTS_SCALE`), nor further up than the night's floor (./nightLayer
 * `NIGHT_ADAPTATION_LUX`).
 */
const NIGHT_METER_W = 256;
const NIGHT_METER_H = 144;
const NIGHT_METER_EVERY_MS = 1000;
const NIGHT_CLIP_SHARE = 0.001;
const NIGHT_OVER_EV = 1;
/** The band of the sky that holds it: this far to each side of the view's bearing, from the horizon up (degrees). */
const SKY_HOLD_AZ_DEG = 30;
const SKY_HOLD_UP_DEG = 18;

/**
 * The exposure has settled when the picture's has stayed within this many stops of the meter's aim for this long (two
 * readings at least). A frame taken sooner is the adapting eye's: the ride's answer over Victoria Harbour was washed
 * out where the frame a minute later was not (2026-11-07).
 */
const SETTLED_EV = 0.1;
const SETTLED_MS = 1_000;

/**
 * The haze, as the air makes it: Beer–Lambert's exp(−βd) (three's FogExp2 is exp(−(ρd)²)), mixed in the scene's linear
 * light before the exposure. Three mixes its fog after the tone mapping and the sRGB encoding, so the fog colour, which
 * is the model's in-scatter in the scene's light unit (as the sky is), stood 6 to 12 times over white there: the far
 * ground, and all of the ground seen from an aircraft, came out white (measured 2026-11-07 at the Golden Gate, sun
 * 70.5°: the ground 3 to 37 km from a 1500 m eye at sRGB 255, and 64 to 107 with the fog taken away;
 * docs/next/matrix-ride.md). So the fog's chunk runs at the head of the tone mapping's, and its own place is empty.
 * FogExp2 is drawn only by this layer; every built-in shader that has the fog's chunk has the tone mapping's.
 */
const FOG_SQUARED = "1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth )";
const FOG_BEER = "1.0 - exp( - fogDensity * vFogDepth )";
/** Where the fog's colour is mixed: a hazed material (./cityLight `sunHaze`) mixes its colour by the angle to the sun. */
const FOG_MIX = "gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );";
const BEER_LAMBERT = (() => {
  if (THREE.ShaderChunk.tonemapping_fragment.includes(FOG_BEER)) return true;
  const fog = THREE.ShaderChunk.fog_fragment;
  if (!fog.includes(FOG_SQUARED) || !fog.includes(FOG_MIX) || !THREE.ShaderChunk.tonemapping_fragment.includes("toneMapping(")) return false;
  THREE.ShaderChunk.tonemapping_fragment = `${fog.replace(FOG_SQUARED, FOG_BEER).replace(FOG_MIX, `${HAZE_COLOUR}\ngl_FragColor.rgb = mix( gl_FragColor.rgb, hazeColour, fogFactor );`)}\n${THREE.ShaderChunk.tonemapping_fragment}`;
  THREE.ShaderChunk.fog_fragment = "";
  return true;
})();
/**
 * The directional lights' loop that picks a fragment's cascade (./cityLight `cascadedLightsChunk`), once for the page.
 * Where three's chunk is not the one it was written against, the sun keeps one map over the whole reach.
 */
const CASCADED = (() => {
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  if (chunk.includes("sunCascaded")) return true;
  const cascaded = cascadedLightsChunk(chunk);
  if (!cascaded) return false;
  THREE.ShaderChunk.lights_fragment_begin = cascaded;
  return true;
})();
/**
 * The sun's shadow maps are drawn again at most this often (ms), when a cascade's box moved, the sun moved, or a tile of
 * buildings, trees or ground came or went: a pass over the city is a few milliseconds, not one a frame. The ground's
 * field of the walls' feet (./cityLight `footTerm`) is drawn again at most as often.
 */
const SHADOW_EVERY_MS = 250;

/**
 * The sky is one triangle over the whole screen, and each pixel's direction is the drawing camera's (`skyFromClip`: its
 * rotation times its inverse projection, set as each camera draws it, the view's or the probe's). It was a sphere round
 * the camera, scaled to the far plane and placed where the camera stood before the ride moved it; on a Linux arm64 GPU
 * (ANGLE, OpenGL ES) one frame in 400 to 2,600 of a Hong Kong ride showed the frame's clear colour above the horizon
 * where three had drawn the sphere without a GL error (docs/next/matrix-ride.md). Nothing here can be clipped, culled or
 * left behind, and the frame's colour is not cleared under it (`autoClearColor`).
 */
const SKY_VERTEX = `
uniform mat4 skyFromClip;
varying vec3 vSkyDir;
void main() {
  vec4 d = skyFromClip * vec4(position.xy, 1.0, 1.0);
  vSkyDir = d.xyz / d.w;
  // Mid-depth: the sky neither tests nor writes depth (it is drawn first, behind everything).
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
const SKY_FRAGMENT = `
#include <common>
uniform sampler2D skyMap;
varying vec3 vSkyDir;
void main() {
  vec3 d = normalize(vSkyDir);
  // Blender's equirectangular layout, ENU (x east, y north, z up): u from the azimuth, v from the elevation.
  vec2 uv = vec2((PI - atan(d.y, d.x)) / (2.0 * PI), 0.5 + asin(clamp(d.z, -1.0, 1.0)) / PI);
  gl_FragColor = vec4(texture2D(skyMap, uv).rgb, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The layers of the photoreal ground a person may hide. */
export type PhotorealLayer = "buildings" | "trees" | "clouds";

type FeatureTile = {
  state: "loading" | "ready" | "failed" | "waiting";
  /** When it failed (the page's clock): it is asked again `FEATURE_LET_GO_MS` later. */
  failedAt?: number;
  group?: THREE.Group;
  error?: string;
  stats?: Record<string, number>;
  provenance?: GroundProvenance | null;
  /** A trees tile's OSM-mapped trees' own provenance (`TreesTile.mapped`), credited beside its main source. */
  mapped?: GroundProvenance | null;
  /** The credits a buildings tile's footprints and heights ask for (`BuildingsTile.credits`). */
  credits?: BuildingCredit[];
  /** A buildings tile's parts as drawn, each with the seat it stands on (geo-core `seatParts`): a walker's ground. */
  parts?: SeatedPart[];
  /**
   * A buildings tile's parts from its file, seated on the ground held when the file came, before its meshes are built
   * (they wait for the captures, the photo and the fine ground): a walker collides with them meanwhile (`buildingsIn`).
   */
  footprints?: SeatedPart[];
  /** A buildings tile's solids from its file, until they are seated as `footprints` (the ground under them held). */
  file?: BuildingPart[];
  /** When it was asked, and when its file came (the page's clock, ms). */
  askedAt?: number;
  fileAt?: number;
  usedAt: number;
  /** When it was drawn (the page's clock, ms). */
  readyAt?: number;
};

/** A buildings tile as a walker's ground reads it (`buildingsIn`): `footprints` stands, its meshes still coming. */
export type BuildingsTileState = "ready" | "footprints" | "failed" | "loading" | "absent";

type BuildingsFile = { filled: BuildingsTile | null; all: BuildingPart[] };
/** The buildings files this page has read, by tile, the last `FILES_KEPT` used first out: every view of the page reads them. */
const keptFiles = new Map<string, Promise<BuildingsFile>>();
function keptBuildingsFile(key: string, read: () => Promise<BuildingsFile>): Promise<BuildingsFile> {
  const had = keptFiles.get(key);
  if (had) {
    keptFiles.delete(key);
    keptFiles.set(key, had);
    return had;
  }
  const p = read();
  keptFiles.set(key, p);
  // A file that did not come is asked again next time.
  p.catch(() => keptFiles.get(key) === p && keptFiles.delete(key));
  while (keptFiles.size > FILES_KEPT) keptFiles.delete(keptFiles.keys().next().value!);
  return p;
}

export interface GroundLayerStats {
  layer: string;
  kind: GroundProvenance["kind"] | "mixed";
  source: string;
  licence: string;
  attribution: string;
  tiles: { ready: number; loading: number; failed: number; firstReadyMs?: number; lastReadyMs?: number; inView?: { tiles: number; ready: number; failed: number } };
  counts: Record<string, number>;
  /** Each credit the drawn things ask for, with how many carry it (the buildings: per footprint dataset, and the LiDAR's). */
  credits?: BuildingCredit[];
  /** The imagery layer's: when its drawn tiles were taken, by source and date, and whether they mix dates. */
  dates?: ImageryDates;
  note?: string;
}

export class PhotorealGround {
  readonly group = new THREE.Group();
  private readonly buildings = new Map<string, FeatureTile>();
  private readonly trees = new Map<string, FeatureTile>();
  private readonly skyTexture = new THREE.DataTexture(new Uint16Array(SKY_W * SKY_H * 4), SKY_W, SKY_H, THREE.RGBAFormat, THREE.HalfFloatType);
  private readonly skyMaterial = new THREE.ShaderMaterial({
    uniforms: { skyMap: { value: this.skyTexture }, skyFromClip: { value: new THREE.Matrix4() } },
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
    toneMapped: true,
  });
  private readonly sky = new THREE.Mesh(screenTriangle(), this.skyMaterial);
  /** The renderer's frame that last drew the sky into the canvas, and the frames drawn with it and without it. */
  private skyDrawnAt = -1;
  private skyFrames = 0;
  private skyMissed = 0;
  private skyMissedState: Record<string, unknown> | null = null;
  /** The sun's light, one per cascade, finest first (./cityLight `cascadeSplits`): a fragment is lit by one of them. */
  private readonly suns: THREE.DirectionalLight[];
  /** Where the cascades split the reach (m): `suns.length + 1` distances. */
  private readonly splits: number[];
  private readonly shadowMapSize: number;
  private readonly footSize: number;
  private readonly fog = new THREE.FogExp2(0xffffff, 0);
  private atmosphere: Atmosphere;
  private airGiven: string[];
  /** The document's air column (`environment.solar`), what a measure's `air` is laid over. */
  private readonly airColumn: Partial<AirColumn>;
  private eyeAltM = 0;
  private readonly pmrem: THREE.PMREMGenerator;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private readonly saved: { fog: THREE.Scene["fog"]; environment: THREE.Texture | null; exposure: number; toneMapping: THREE.ToneMapping; shadows: boolean; clearColour: boolean };
  private lastSelect = -Infinity;
  private lastSun = -Infinity;
  /** Tiles in flight, per layer (the buildings' map or the trees'): a slow building tile never holds the trees back. */
  private readonly inflight = new Map<Map<string, FeatureTile>, number>();
  private sunStats: Record<string, unknown> = {};
  /** The frame's meter (./groundMeter): its render target, its pixels, and the exposure shown and aimed at. */
  private readonly meterTarget = new THREE.WebGLRenderTarget(METER_W, METER_H, { type: THREE.FloatType, depthBuffer: true });
  private readonly meterPixels = new Float32Array(METER_W * METER_H * 4);
  private meterBusy = false;
  /** The night's meter (the whole frame, small): its target, its pixels, the scale it holds the exposure at, and what it read (cd/m²). */
  private readonly nightMeterTarget = new THREE.WebGLRenderTarget(NIGHT_METER_W, NIGHT_METER_H, { type: THREE.FloatType, depthBuffer: true });
  private readonly nightMeterPixels = new Float32Array(NIGHT_METER_W * NIGHT_METER_H * 4);
  private nightMeterBusy = false;
  private nightMeterFailed: string | null = null;
  private lastNightMeter = -Infinity;
  private nightHold: number | null = null;
  private nightFrame: Record<string, number> | null = null;
  private warmed = false;
  private lastMeter = -Infinity;
  private lastAdapt = -Infinity;
  /** The light's exposure: the incident meter's scale (luminance in cd/m² to the picture's linear value), compensated. */
  private incidentScale = 0;
  private meterReading: GroundMeterReading | null = null;
  private meterFailed: string | null = null;
  /** The haze's in-scatter as fitted (linear, the scene's light unit). */
  private hazeRgb: [number, number, number] = [0, 0, 0];
  /** The ground's luminance in the last reading (cd/m²: percentiles), its share over a white wall in full sun, and where (x right, y up, 0–1). */
  private meterSpread: Record<string, unknown> | null = null;
  private shownScale = 0;
  /** Since when (the page's clock) the picture's exposure has stayed within `SETTLED_EV` of a metered aim; Infinity while not. */
  private settledSince = Infinity;
  private exposureOffEv = Infinity;
  /** The exposure is held by the lit windows in view (the night), not by the light or the ground. */
  private byLights = false;
  private lastNow = 0;
  /** The sky picture last drawn (cd/m², skyEquirect's layout), and the scale that holds its bright band ahead (`SKY_OVER_EV`). */
  private skyPicture: Float32Array | null = null;
  private skyHold = Infinity;
  private bySky = false;
  /** The weather stream's cloud cover for the hour, or null: a clear sky. */
  private clouds: CloudCover | null = null;
  /** The clouds as volumes (./cloudPass): the view's two passes and the ground's shadow. */
  private readonly cloudPass = new CloudPass(40);
  private readonly sunDisc = new SunDisc(LIGHT_UNIT);
  /** The quality step (./qualitySteps): the frame's time steps the clouds, the lamps' picture, the trees and the sparks down and up. */
  private quality: QualityGovernor = new QualityGovernor(0);
  private cloudStepsMost = 40;
  /** The view's pixel ratio as the studio set it: a quality step draws a share of it, and it is put back when the Matrix goes. */
  private basePixelRatio = 1;
  private pixelsChanged: (() => void) | null = null;
  private applyQuality(): void {
    const q = this.quality.step;
    this.cloudPass.steps = Math.min(this.cloudStepsMost, q.cloudSteps);
    this.cloudPass.setQuality(q.cloudScale, q.clouds);
    this.night.setQuality(q.lampFieldPx, q.sparks);
    // The buildings' reach is the step's too: the tiles are chosen again at once.
    this.lastSelect = -Infinity;
    // The view's own pixels: the canvas keeps its place on the page and is stretched to it.
    const ratio = this.basePixelRatio * q.pixelScale;
    if (Math.abs(this.renderer.getPixelRatio() - ratio) > 1e-3) {
      this.renderer.setPixelRatio(ratio);
      // The studio's own targets follow the view's pixels (its occlusion's, its lines' widths).
      this.pixelsChanged?.();
    }
    this.group.traverse((o) => {
      const trees = o as THREE.InstancedMesh;
      if (trees.isInstancedMesh && typeof trees.userData.treeTotal === "number") trees.count = Math.max(1, Math.ceil(trees.userData.treeTotal * q.treeShare));
    });
    this.sunStats = { ...this.sunStats, quality: this.quality.stats() };
  }
  private readonly cloudsFront = new THREE.Group();
  /** The highest drawn terrain above sea level (m), read once a second from the tiles' boxes. */
  private terrainTopM = -Infinity;
  private lastTerrainTop = -Infinity;
  private terrainTop(): number {
    let top = -Infinity;
    const at = new THREE.Vector3();
    this.terrain.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.visible) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox;
      if (box) top = Math.max(top, (mesh.getWorldPosition(at).z + box.max.z) / 1000);
    });
    return top + this.geo.origin.heightM;
  }
  /** The ground's height the clouds' base was set over (m), and whether a scene is still being made. */
  private cloudGroundM = 0;
  private cloudsMaking = false;
  /** The wind (m/s east, north) that carries the clouds, and the page's clock it is counted from. */
  private cloudWind: readonly [number, number] = [0, 0];
  private disposed = false;
  /** The trees' models (./treeImpostors), read once from what ships: every tree is drawn as one of them. */
  private readonly treeModels: TreeImpostors;
  /** Captured places as splats (./splatCaptures); inside one, the modelled buildings and trees step aside. */
  private readonly captures: SplatCaptures;
  /** The night's sky, ground lights and windows (./nightLayer). */
  private readonly night: NightLayer;
  /** Where the scene's one directional light comes from: the sun, or the moon when its beam is the brighter. */
  private readonly lightDir = new THREE.Vector3(0, -0.5, 0.8).normalize();
  /** The loaded buildings' walls, for each wall's sky (./cityLight). */
  private readonly occluders = new OccluderIndex();
  private readonly skies = new SkyKeeper(this.occluders);
  /** Each cascade's shadow box (./cityLight `fitSunShadow`), and whether and when the maps were last drawn. */
  private shadowBoxes: Array<ShadowBox | null> = [];
  private shadowDirty = true;
  /**
   * The ground's field of the walls' terms at their feet (./cityLight `footTerm`): one quad a wall per buildings tile,
   * added into a target over a box ahead of the eye, `FOOT_TEXEL_M` a texel, and read by the ground's shader.
   */
  private readonly footScene = new THREE.Scene();
  private readonly footMeshes = new Map<string, THREE.Mesh>();
  private readonly footMaterial = new THREE.ShaderMaterial({ vertexShader: FOOT_VERTEX, fragmentShader: `#include <common>\n${FOOT_FRAGMENT}`, blending: THREE.AdditiveBlending, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
  private readonly footCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  private readonly footTarget: THREE.WebGLRenderTarget | null;
  private readonly footUniforms: FootUniforms = { footMap: { value: null }, footBox: { value: new THREE.Vector4(0, 0, 1, 1) }, footOn: { value: 0 }, facadeCityK: FACADE_LIGHT.facadeCityK };
  private footCentre: [number, number] | null = null;
  private footDirty = true;
  private lastFootDraw = -Infinity;
  private footDraws = 0;
  /** Each buildings tile's walls that stand on the ground, and their box (ENU m): for `footAt`. */
  private readonly footWalls = new Map<string, { box: [number, number, number, number]; walls: ReadonlyArray<{ a: readonly [number, number]; b: readonly [number, number]; h: number }> }>();
  /** The point looked at on the ground (ENU m), at the last selection. */
  private lookAt: [number, number] | null = null;
  private lastShadowDraw = -Infinity;
  private shadowDraws = 0;
  private readonly lightRotation = new THREE.Matrix4();
  /** The haze's lobe toward the sun, shared by every hazed material (./cityLight `sunHaze`). */
  private readonly haze = hazeUniforms();
  private hazeLobeStats: Record<string, unknown> = {};
  /**
   * The city's light, part by part (the Viewport's `__threed.matrix`: what each costs), and the values a measure may
   * try on one loaded view (scripts/workbench/matrix-metric.py's sweep): the walls' `CITY_K` and `GROUND_REFLECTED_K`,
   * and `ev`, stops on the incident meter's compensation (`COMPENSATION_EV`; the frame's highlights still bring it down);
   * and the terms a measure takes out one at a time, to read each one's share of the frame's tone
   * (docs/research/matrix-photoreal.md § what compresses the towers' tones). Nothing but a measure sets them.
   */
  private parts: {
    shadows: boolean; occlusion: boolean; coated: boolean; hazeLobe: boolean; cityK: number; groundK: number; ev: number;
    /** Factors a measure takes a term out with (1 as drawn): the haze's extinction, the walls' sky light and their reflection. */
    haze: number; diffuseK: number; specK: number;
    /** 0 as drawn; 1 every wall pixel one grey albedo (./facadeMaterial `FLAT_ALBEDO`): what the albedos' spread adds. */
    albedoFlat: number;
    /** A measure holds one quality step (./qualitySteps); null as drawn: the frames' time decides. */
    quality?: number | null;
    /** The curve the picture is developed by. */
    tone: ToneCurve;
    /** Laid over the document's air column (the day's measured aerosol, a ground's albedo), or null. */
    air: Partial<AirColumn> | null;
  } = { shadows: true, occlusion: true, coated: true, hazeLobe: true, cityK: CITY_K, groundK: GROUND_REFLECTED_K, ev: 0, haze: 1, diffuseK: 1, specK: 1, albedoFlat: 0, tone: "aces", air: null };

  constructor(
    readonly geo: GeoReference,
    private readonly host: HTMLElement,
    private readonly terrain: TerrainLayer,
    private readonly scene: THREE.Scene,
    private readonly renderer: THREE.WebGLRenderer,
    /** The world's instant and air column (`environment.solar`), or null: this clock and the standard column. */
    private readonly solar: EnvironmentSolar | null,
    /** The document's `<capture>` elements, and how a ref from the document is read. */
    placed: { captures: readonly PlacedCaptureRef[]; readRef: ReadRef } = { captures: [], readRef: async () => null },
    /** The sun's cascades and each one's map side (px), and the ground field's side (0: none): the GPU budget's (./gpuBudget). */
    budget: { cascades: number; mapSize: number; footMapSize: number; treePictureScale?: number; cloudSteps?: number; qualityStep?: number; pixelsChanged?: () => void } = { cascades: 1, mapSize: 4096, footMapSize: 0 },
  ) {
    this.shadowMapSize = budget.mapSize;
    const cascades = CASCADED ? Math.max(1, budget.cascades) : 1;
    this.splits = cascadeSplits(SHADOW_NEAR_M, SHADOW_REACH_M, cascades);
    this.suns = Array.from({ length: cascades }, () => new THREE.DirectionalLight(0xffffff, 3));
    this.footSize = budget.footMapSize;
    this.footTarget = budget.footMapSize > 0 ? new THREE.WebGLRenderTarget(budget.footMapSize, budget.footMapSize, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }) : null;
    this.footUniforms.footMap.value = this.footTarget?.texture ?? null;
    this.footScene.add(this.footCamera);
    this.group.name = "photoreal-ground";
    this.treeModels = new TreeImpostors((path) => placed.readRef(`${SHIPPED_GLOBAL}/${path}`), TREE_MANIFEST_PATH, renderer.capabilities.getMaxAnisotropy(), (m) => void this.night.lit(sunHaze(m, this.haze, this.cloudPass.shadow)), budget.treePictureScale ?? 1);
    // The sky is drawn first, under everything (the terrain's group is -1): every pixel the ground does not cover is
    // the sky, whose lower half is the lit ground through the air (3d-core skyEquirect). Before, the sky was drawn
    // after the ground and tested against the depth: the far ground beyond the drawn tiles kept the canvas's clear
    // alpha, white on the page and black in the JPEG an agent's ride is answered with (docs/next/matrix-ride.md).
    this.group.renderOrder = -2;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.saved = { fog: scene.fog, environment: scene.environment, exposure: renderer.toneMappingExposure, toneMapping: renderer.toneMapping, shadows: renderer.shadowMap.enabled, clearColour: renderer.autoClearColor };
    // The sky covers every pixel of every frame: the frame's colour is not cleared under it (the depth and stencil are).
    renderer.autoClearColor = false;
    const air = airColumnFromSolar(solar);
    this.airGiven = air.given;
    this.airColumn = air.column;
    this.atmosphere = buildAtmosphere(air.column, ATMOSPHERE_TABLES);
    Object.assign(this.skyTexture, { wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, colorSpace: THREE.LinearSRGBColorSpace });
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1;
    // Which frame drew the sky into the canvas (`afterFrame`): a frame drawn into a target (the meter, the probe) is not one.
    this.sky.onBeforeRender = (r, _scene, camera) => {
      this.aimSky(camera);
      if (r.getRenderTarget() === null) this.skyDrawnAt = r.info.render.frame;
    };
    this.group.add(this.sky);
    // The clouds above the eye after the sky, the stars and the moon; the clouds below it after the ground (./cloudPass).
    this.cloudStepsMost = budget.cloudSteps ?? 40;
    this.quality = new QualityGovernor(budget.qualityStep ?? 0);
    this.basePixelRatio = renderer.getPixelRatio();
    this.pixelsChanged = budget.pixelsChanged ?? null;
    this.cloudsFront.renderOrder = 6;
    this.cloudsFront.add(this.cloudPass.mesh);
    this.group.add(this.cloudsFront);
    // The sun's shadow over what the camera sees to SHADOW_REACH_M (./cityLight), one map a cascade, finest first in the
    // scene's order (three keeps that order among its shadow-casting lights): each box is fitted in `fitShadow`.
    for (const sun of this.suns) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
      this.group.add(sun, sun.target);
    }
    this.captures = new SplatCaptures(geo, renderer, host, placed.captures, placed.readRef);
    this.group.add(this.captures.group);
    this.night = new NightLayer(geo, LIGHT_UNIT);
    // The bridges drawn from their dimensions that stand within the scene, and their lamps at night.
    const here = (b: BridgeModel) => { const q = geodeticToEnu({ latDeg: b.near[0], lonDeg: b.near[1], heightM: 0 }, geo.origin); return Math.hypot(q[0], q[1]) < 80_000 + b.reachM; };
    this.bridges = BRIDGE_MODELS.filter(here);
    this.bridgeReplaces = new Set(this.bridges.flatMap((b) => b.replaces));
    // A lamp over the roadway lights it (its height over it); one strung on a cable lights nothing under it (0).
    this.night.setBridgeLamps(this.bridges.flatMap((b) => b.lamps().map((l) => ({ at: this.bridgeEnu(b, l.at), cd: l.cd, cctK: l.cctK, overM: l.overM ?? 0 }))));
    this.night.setFloods(this.bridges.flatMap((b) => b.floods().map((f) => ({ at: this.bridgeEnu(b, f.at), toward: this.bridgeEnu(b, f.toward), cd: f.cd, beamRad: f.beamRad, cctK: f.cctK }))));
    // The city's glow comes with Black Marble's tiles: the sky is drawn again with it.
    this.night.onGlow = () => (this.lastSun = -Infinity);
    this.group.add(this.night.group);
    // The sun's disc: in the night's group, so it is drawn where the moon is, after the sky and before the ground.
    this.sunDisc.mesh.renderOrder = -0.75;
    this.night.group.add(this.sunDisc.mesh);
    this.applyQuality();
    // The ground's tiles: the night's lights, and the haze's lobe toward the sun. A ground tile that comes or goes
    // changes what casts the sun's shadow (its z14 and finer tiles cast).
    terrain.emission = (m, t) => {
      this.shadowDirty = true;
      // And the walls' feet: the ground's sky light where the buildings round it hide the sky (./cityLight `footOccluded`).
      return m instanceof THREE.MeshStandardMaterial ? this.night.lit(sunHaze(footOccluded(this.night.litGround(m, t), this.footUniforms), this.haze, this.cloudPass.shadow)) : this.night.litGround(m, t);
    };
    // Under a capture's cells the ground sinks in the depth test, as the buildings and trees step aside there.
    void this.captures.ready.then(() => {
      if (!this.disposed) terrain.setSink(this.captures.cells());
    });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // The exposure is a camera's meter (3d-core exposure.ts), developed by ACES Filmic: its shoulder keeps a sunlit wall
    // and the bright air at the horizon from clipping, and its toe gives the ground a photograph's contrast
    // (`EXPOSURE_COMPENSATION_EV`). Under the linear curve the noon frames were dim and flat (docs/next/matrix-ride.md).
    renderer.toneMapping = TONE_CURVES.aces;
    scene.fog = this.fog;
  }

  /** Once a frame: follow the camera with the sky and the sun's shadow box; choose and load tiles (throttled). */
  update(camera: THREE.PerspectiveCamera, target: THREE.Vector3, now: number): void {
    this.captures.update(camera, now);
    // The eye's height above sea level: the georeference's origin plus the camera's (scene mm).
    const alt = Math.max(0, this.geo.origin.heightM + camera.position.z / 1000);
    if (now - this.lastSun > SUN_EVERY_MS || Math.abs(alt - this.eyeAltM) > Math.max(200, 0.25 * this.eyeAltM)) {
      this.eyeAltM = alt;
      this.placeSun();
    }
    this.night.setWater(this.terrain.waterLevelAtOrigin() - this.geo.origin.heightM, Math.hypot(this.cloudWind[0], this.cloudWind[1]));
    this.night.frame(camera, this.renderer, [target.x / 1000, target.y / 1000, target.z / 1000]);
    this.sunDisc.frame(camera);
    // The clouds: the eye's place over the scene's origin, and the wind's drift since the page opened.
    const driftS = now / 1000;
    this.cloudPass.frame(camera.position.x / 1000, camera.position.y / 1000, alt, this.geo.origin.heightM, [this.cloudWind[0] * driftS, this.cloudWind[1] * driftS]);
    // Where the terrain stands as high as a cloud's base, a ray stops at it (./cloudPass: the terrain's distance).
    if (now - this.lastTerrainTop > 1000) {
      this.lastTerrainTop = now;
      this.terrainTopM = this.terrainTop();
    }
    this.cloudPass.render(this.renderer, camera, this.terrainTopM > this.cloudPass.lowestBaseM - 100 ? this.terrain.group : null);
    if (this.cloudsMaking && this.cloudPass.ready) {
      // The scene's columns are made: the light under them, the environment and the exposure are counted again.
      this.cloudsMaking = false;
      this.placeSun();
    }
    // Once the sky lights the scene and the haze is set: the ground's shader programs, compiled off the frame.
    if (!this.warmed && this.envTarget) {
      this.warmed = true;
      void this.terrain.warmMaterials(this.renderer, camera, this.scene);
    }
    this.meterFrame(camera, now);
    this.nightMeterFrame(camera, now);
    if (this.incidentScale > 0) {
      // At night the lights in the frame hold the exposure (the night's meter); until it has read, or where it cannot,
      // lit buildings in the view hold it at their windows' rule (./groundMeter `lightsScale`).
      const lightsOn = this.night.uniforms.nightOn.value;
      const open = this.meterReading?.scale ?? this.incidentScale;
      const hold = lightsOn > 0 ? Math.max(LIGHTS_SCALE, this.nightHold ?? (this.buildingsInView.ready > 0 ? LIGHTS_SCALE : Infinity)) : Infinity;
      this.byLights = hold < open;
      this.skyHold = this.skyHoldScale(camera);
      const metered = this.byLights ? open * (hold / open) ** lightsOn : open;
      this.bySky = this.skyHold < metered;
      const aim = Math.min(metered, this.skyHold);
      this.shownScale = adapt(this.shownScale, aim, Number.isFinite(this.lastAdapt) ? (now - this.lastAdapt) / 1000 : Infinity);
      this.lastAdapt = now;
      this.renderer.toneMappingExposure = this.shownScale / LIGHT_UNIT;
      // A metered aim (or the incident meter where the frame's meter cannot read) the picture has reached.
      this.exposureOffEv = Math.abs(Math.log2(this.shownScale / aim));
      const read = this.meterReading !== null || this.meterFailed !== null;
      if (!read || this.exposureOffEv > SETTLED_EV) this.settledSince = Infinity;
      else if (this.settledSince === Infinity) this.settledSince = now;
    }
    // The frame's time steps the quality (./qualitySteps): this browser draws every step itself.
    if (this.lastNow > 0 && this.quality.frame(now - this.lastNow, now)) this.applyQuality();
    this.lastNow = now;
    this.fitShadow(camera, target, now);
    // The sun in the camera's frame, for the haze's lobe.
    camera.updateMatrixWorld();
    this.haze.hazeSunView.value.copy(this.sunDir).transformDirection(camera.matrixWorldInverse);
    if (now - this.lastSelect < SELECT_EVERY_MS) return;
    this.lastSelect = now;
    this.fitHaze(camera);
    // Around the point the camera looks at (the orbit's target, a ride's look point): fly_to stands 1.5 km off the
    // place it shows, and tiles around the eye loaded the water in front of it before the place (browser_matrix_splats).
    const ground = enuToGeodetic([target.x / 1000, target.y / 1000, 0], this.geo.origin);
    this.around = { latDeg: Math.round(ground.latDeg * 1e5) / 1e5, lonDeg: Math.round(ground.lonDeg * 1e5) / 1e5 };
    this.lookAt = [target.x / 1000, target.y / 1000];
    // And in front of the eye: a ride's look point is the ridden thing, but from 300 to 1,500 m up the frame shows the
    // ground for kilometres ahead of it (a city, not bare photo, is what it must show).
    const view = inView(camera);
    const eye = enuToGeodetic([camera.position.x / 1000, camera.position.y / 1000, 0], this.geo.origin);
    const near = (z: number, range: number, ahead: number) =>
      mergeNearest(
        // A tile in view goes before every tile out of it: round a helicopter over Victoria Harbour the nearest tiles
        // were water and Kowloon behind it, and the shore the frame showed waited (2026-11-07).
        tilesAround(ground.latDeg, ground.lonDeg, z, range).map((t) => [t, distanceM(t, ground) + (view(t, this.geo) ? 0 : OUT_OF_VIEW_M)] as const),
        tilesAround(eye.latDeg, eye.lonDeg, z, ahead).filter((t) => view(t, this.geo)).map((t) => [t, distanceM(t, eye)] as const),
      );
    // A slower device's quality step holds the buildings of a shorter reach (./qualitySteps).
    const reach = this.quality.step.buildingsReach;
    // The tiles a walker's ground asked for (`buildingsIn`) come first, while it asks.
    for (const [k, w] of this.asked) if (now - w.at > ASKED_MS) this.asked.delete(k);
    const asked = [...this.asked.values()].map((w) => w.t);
    const wantB = [...asked, ...near(BUILDINGS_ZOOM, BUILDINGS_ROUND_M * reach, BUILDINGS_AHEAD_M * reach).filter((t) => !this.asked.has(tileKey(t)))], wantT = near(TREES_ZOOM, TREES_RANGE_M, TREES_AHEAD_M);
    // Nearest first, in view before out of it: the tiles at the point looked at are the ones a person sees.
    // Buildings and trees in turn: they share the slots, and a slow source of one (Overpass) does not starve the other.
    for (let i = 0; i < Math.max(wantB.length, wantT.length); i++) {
      const b = wantB[i], tr = wantT[i];
      if (b) this.load(this.buildings, b, now, () => this.fetchBuildings(b), (got) => this.buildingTile(b, got), { urgent: this.asked.has(tileKey(b)), file: (got, tile) => (tile.file = this.standingParts(got.all).parts) });
      if (tr) this.load(this.trees, tr, now, () => this.fetchTrees(tr), (got) => this.treeTile(tr, got));
    }
    // The building tiles the frame shows, and how many of them stand: what "the towers within seconds" is measured by.
    const seen = wantB.filter((t) => view(t, this.geo)).map((t) => this.buildings.get(tileKey(t))?.state);
    this.buildingsInView = { tiles: seen.length, ready: seen.filter((s) => s === "ready").length, failed: seen.filter((s) => s === "failed").length };
    this.night.selectLamps(near(15, LAMPS_RANGE_M, LAMPS_AHEAD_M), (lat, lon) => this.terrain.heightAt(lat, lon, 15), now);
    this.cull(this.buildings, new Set(wantB.map(tileKey)), now);
    this.skies.step();
    this.cull(this.trees, new Set(wantT.map(tileKey)), now);
    this.host.dataset.ground = JSON.stringify(this.stats());
    this.host.dataset.exposure = JSON.stringify({ offEv: Math.round(this.exposureOffEv * 1000) / 1000, settledMs: Math.max(0, Math.round(now - this.settledSince)), settled: this.exposureSettled() });
  }

  /** Whether the picture's exposure has reached the meter's aim and held it (`SETTLED_EV`, `SETTLED_MS`). */
  exposureSettled(): boolean {
    return this.lastNow - this.settledSince >= SETTLED_MS;
  }

  /**
   * Each cascade's shadow box for this view (./cityLight `shadowNeed` over its slice, `fitSunShadow`), and the maps drawn
   * again when a box, the light or the tiles changed, at most every `SHADOW_EVERY_MS`. Moving the light between draws
   * changes nothing drawn: three takes the shadow's matrix when it draws the map, and the light's direction stays the sun's.
   */
  private fitShadow(camera: THREE.PerspectiveCamera, target: THREE.Vector3, now: number): void {
    this.lightRotation.lookAt(this.lightDir, new THREE.Vector3(), this.suns[0]!.shadow.camera.up);
    camera.updateMatrixWorld();
    // The ground's level: the point looked at's, or the sea's when that is higher (a ride's look point is in the air).
    const groundZ = Math.min(target.z, 0);
    this.suns.forEach((sun, k) => {
      // A slice a tenth longer toward the eye than its split: a fragment at a split is inside the finer map.
      const from = k === 0 ? 0 : this.splits[k]! * 0.9;
      const box = fitSunShadow(this.shadowBoxes[k] ?? null, shadowNeed(camera, this.lightRotation, groundZ, from, this.splits[k + 1]!), this.shadowMapSize);
      if (!box) return;
      this.shadowBoxes[k] = box;
      this.shadowDirty = true;
      const cam = sun.shadow.camera;
      // The light stands back from the box's sunward face along the beam; its camera's frame is the box's.
      const back = 1_000_000;
      const centre = new THREE.Vector3(box.cx, box.cy, box.zMax).applyMatrix4(this.lightRotation);
      sun.target.position.copy(centre);
      sun.position.copy(centre).addScaledVector(this.lightDir, back);
      sun.target.updateMatrixWorld();
      sun.updateMatrixWorld();
      Object.assign(cam, { left: -box.w / 2, right: box.w / 2, top: box.h / 2, bottom: -box.h / 2, near: back / 2, far: back + (box.zMax - box.zMin) });
      cam.updateProjectionMatrix();
      // Half a metre of depth, and a texel and a half along the normal: no acne on a wall the sun grazes.
      sun.shadow.bias = -500 / (cam.far - cam.near);
      sun.shadow.normalBias = (1.5 * box.w) / this.shadowMapSize;
    });
    this.drawFoot(camera, now);
    if (!this.shadowDirty || !this.parts.shadows || now - this.lastShadowDraw < SHADOW_EVERY_MS) return;
    this.renderer.shadowMap.needsUpdate = true;
    this.shadowDirty = false;
    this.lastShadowDraw = now;
    this.shadowDraws++;
  }

  /**
   * The sun's lights as the shadows part says: with shadows, every cascade (the chunk lights a fragment by one); without,
   * the first alone, unshadowed, so the sun is not counted once a cascade.
   */
  private applyShadows(): void {
    this.suns.forEach((sun, k) => {
      sun.castShadow = this.parts.shadows;
      sun.visible = this.parts.shadows || k === 0;
    });
  }

  /**
   * The ground's field of the walls' feet over a box ahead of the eye (half of it ahead, a quarter behind), taken again
   * when the eye moves an eighth of it or a buildings tile comes or goes, at most every `SHADOW_EVERY_MS`. Its centre
   * stays on a whole texel, so a still wall's term falls in the same texels.
   */
  private drawFoot(camera: THREE.PerspectiveCamera, now: number): void {
    const target = this.footTarget;
    if (!target || !this.parts.occlusion) {
      this.footUniforms.footOn.value = 0;
      return;
    }
    const span = this.footSize * FOOT_TEXEL_M;
    const ahead = camera.getWorldDirection(new THREE.Vector3()).setZ(0);
    if (ahead.lengthSq() > 1e-9) ahead.normalize();
    const want: [number, number] = [camera.position.x / 1000 + (ahead.x * span) / 4, camera.position.y / 1000 + (ahead.y * span) / 4];
    const moved = !this.footCentre || Math.hypot(want[0] - this.footCentre[0], want[1] - this.footCentre[1]) > span / 8;
    if ((!moved && !this.footDirty) || now - this.lastFootDraw < SHADOW_EVERY_MS) return;
    if (moved) this.footCentre = [Math.round(want[0] / FOOT_TEXEL_M) * FOOT_TEXEL_M, Math.round(want[1] / FOOT_TEXEL_M) * FOOT_TEXEL_M];
    const [cx, cy] = this.footCentre!;
    Object.assign(this.footCamera, { left: -span / 2, right: span / 2, top: span / 2, bottom: -span / 2 });
    this.footCamera.position.set(cx, cy, 10);
    this.footCamera.updateProjectionMatrix();
    this.footCamera.updateMatrixWorld();
    const r = this.renderer;
    // As the meter's: a shadow draw that is due is the view's, not this pass's.
    const before = { target: r.getRenderTarget(), shadows: r.shadowMap.autoUpdate, due: r.shadowMap.needsUpdate, clear: r.getClearColor(new THREE.Color()), alpha: r.getClearAlpha() };
    try {
      r.shadowMap.autoUpdate = false;
      r.shadowMap.needsUpdate = false;
      r.setRenderTarget(target);
      r.setClearColor(0x000000, 0);
      r.clear();
      r.render(this.footScene, this.footCamera);
    } finally {
      r.setRenderTarget(before.target);
      r.setClearColor(before.clear, before.alpha);
      r.shadowMap.autoUpdate = before.shadows;
      r.shadowMap.needsUpdate = before.due;
    }
    this.footUniforms.footBox.value.set(cx - span / 2, cy - span / 2, cx + span / 2, cy + span / 2);
    this.footUniforms.footOn.value = 1;
    this.footDirty = false;
    this.lastFootDraw = now;
    this.footDraws++;
  }

  /** A buildings tile's walls that stand on the ground, as the field's quads (ENU m); none: the tile's quads go. */
  private setFoot(tile: string, walls: ReadonlyArray<{ a: readonly [number, number]; b: readonly [number, number]; h: number }>): void {
    const was = this.footMeshes.get(tile);
    if (was) (this.footScene.remove(was), was.geometry.dispose(), this.footMeshes.delete(tile), (this.footDirty = true));
    this.footWalls.delete(tile);
    if (!this.footTarget || !walls.length) return;
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const w of walls) (box[0] = Math.min(box[0], w.a[0], w.b[0])), (box[1] = Math.min(box[1], w.a[1], w.b[1])), (box[2] = Math.max(box[2], w.a[0], w.b[0])), (box[3] = Math.max(box[3], w.a[1], w.b[1]));
    this.footWalls.set(tile, { box, walls });
    const position: number[] = [], wall: number[] = [], height: number[] = [];
    for (const w of walls) {
      const q = footQuad(w.a, w.b, w.h);
      if (q) position.push(...q.position), wall.push(...q.wall), height.push(...q.height);
    }
    if (!position.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    g.setAttribute("footWall", new THREE.Float32BufferAttribute(wall, 4));
    g.setAttribute("footH", new THREE.Float32BufferAttribute(height, 1));
    const m = new THREE.Mesh(g, this.footMaterial);
    this.footScene.add(m);
    this.footMeshes.set(tile, m);
    this.footDirty = true;
  }

  /**
   * The walls' terms at a ground point (ENU m) and the ground's sky share there, summed on the processor over the walls
   * of the tiles within reach (./cityLight `footTerm`, `footShare`): what the field holds at that texel, for the stats.
   */
  private footAt(x: number, y: number): { terms: number; share: number } {
    let terms = 0;
    for (const { box, walls } of this.footWalls.values()) {
      if (x < box[0] - FOOT_REACH_M || x > box[2] + FOOT_REACH_M || y < box[1] - FOOT_REACH_M || y > box[3] + FOOT_REACH_M) continue;
      for (const w of walls) terms += footTerm(x, y, w.a, w.b, w.h);
    }
    return { terms: Math.round(terms * 1000) / 1000, share: Math.round(footShare(terms, this.parts.cityK) * 1000) / 1000 };
  }

  /** The city's light, part by part: on or off (what each costs, and what each draws). */
  setParts(parts: Partial<PhotorealGround["parts"]>): PhotorealGround["parts"] {
    Object.assign(this.parts, parts);
    if (parts.quality !== undefined) {
      this.quality.pin(parts.quality);
      this.applyQuality();
    }
    FACADE_LIGHT.facadeOcclusion.value = this.parts.occlusion ? 1 : 0;
    FACADE_LIGHT.facadeCoated.value = this.parts.coated ? 1 : 0;
    FACADE_LIGHT.facadeCityK.value = this.parts.cityK;
    FACADE_LIGHT.facadeGroundK.value = this.parts.groundK;
    FACADE_LIGHT.facadeDiffuseK.value = this.parts.diffuseK;
    FACADE_LIGHT.facadeSpecK.value = this.parts.specK;
    FACADE_LIGHT.facadeFlat.value = this.parts.albedoFlat;
    this.renderer.toneMapping = TONE_CURVES[this.parts.tone] ?? TONE_CURVES.aces;
    if (parts.air !== undefined) {
      const air = airColumnFromSolar(this.solar);
      this.atmosphere = buildAtmosphere({ ...this.airColumn, ...(this.parts.air ?? {}) }, ATMOSPHERE_TABLES);
      this.airGiven = [...air.given, ...Object.keys(this.parts.air ?? {}).map((k) => `${k} (a measure's)`)];
    }
    // The meter reads the light again at the new compensation, air or curve (and the frame's highlights at its next reading).
    if (parts.ev !== undefined || parts.air !== undefined || parts.tone !== undefined) (this.lastSun = -Infinity), (this.meterReading = null);
    this.applyShadows();
    this.shadowDirty = true;
    this.footDirty = true;
    this.lastSelect = -Infinity;
    return { ...this.parts };
  }

  private sunDir = new THREE.Vector3(0, -0.5, 0.8).normalize();
  /** The instant a recorded replay draws (unix ms), or null: the light follows the document's instant or now. */
  private drawnMs: number | null = null;

  /** The time being drawn. The sun, sky and exposure are drawn again when it moves a minute or more, or when a replay starts or ends. */
  setDrawnInstant(ms: number | null): void {
    const same = ms === null ? this.drawnMs === null : this.drawnMs !== null && Math.abs(ms - this.drawnMs) < 60_000;
    if (same) return;
    this.drawnMs = ms;
    this.lastSun = -Infinity;
  }

  /** The hour's cloud cover (the weather stream's, through the document): the sky is drawn again on the next frame. */
  setClouds(cover: CloudCover | null): void {
    this.cloudsGiven = cover;
    if (this.hiddenLayers.has("clouds")) return;
    if (JSON.stringify(cover) === JSON.stringify(this.clouds)) return;
    this.clouds = cover;
    this.placeClouds();
    this.lastSun = -Infinity;
  }

  /**
   * The scale that puts the bright sky ahead `SKY_OVER_EV` stops over the highlight: the sky picture's 90th percentile
   * of luminance over the band `SKY_HOLD_AZ_DEG` to each side of the camera's bearing, from the horizon up
   * `SKY_HOLD_UP_DEG`. Infinity with no picture, or a camera that looks straight down.
   */
  private skyHoldScale(camera: THREE.Camera): number {
    const sky = this.skyPicture;
    if (!sky) return Infinity;
    const f = camera.getWorldDirection(new THREE.Vector3());
    if (Math.hypot(f.x, f.y) < 0.2) return Infinity;
    const az = Math.atan2(f.y, f.x), found: number[] = [];
    const rows = Math.max(1, Math.round((SKY_HOLD_UP_DEG / 180) * SKY_H)), cols = Math.round((SKY_HOLD_AZ_DEG / 360) * SKY_W);
    // Column i looks at the azimuth π − 2π(i + ½)/w (atmosphere.ts skyEquirect).
    const centre = Math.round(((Math.PI - az) / (2 * Math.PI)) * SKY_W - 0.5);
    for (let j = SKY_H >> 1; j < (SKY_H >> 1) + rows; j++)
      for (let di = -cols; di <= cols; di++) {
        const i = (((centre + di) % SKY_W) + SKY_W) % SKY_W, o = (j * SKY_W + i) * 3;
        found.push(0.2126 * sky[o]! + 0.7152 * sky[o + 1]! + 0.0722 * sky[o + 2]!);
      }
    found.sort((p, q) => p - q);
    const bright = found[Math.floor(found.length * 0.9)] ?? 0;
    return bright > 0 ? lightsScale(bright / 2 ** SKY_OVER_EV) : Infinity;
  }

  /** The wind that carries the clouds (m/s toward east and north); none holds them still. */
  setCloudWind(eastMps: number, northMps: number): void {
    this.cloudWind = [eastMps, northMps];
  }

  /** The cover as volumes over the ground at the scene's origin (3d-core cloud-volume.ts `cloudScene`). */
  private placeClouds(): void {
    const o = this.geo.origin;
    this.cloudGroundM = this.terrain.heightAt(o.latDeg, o.lonDeg) ?? o.heightM;
    this.cloudPass.setScene(cloudScene(this.clouds, this.cloudGroundM));
    this.cloudsMaking = true;
  }

  /** The sun of the world's place and instant, its beam after the air it crosses, the sky it lights, and the exposure. */
  private placeSun(): void {
    this.lastSun = performance.now();
    const instantUtc = this.solar?.instantUtc ?? null;
    const { at, from } = sunInstant({ replayMs: this.drawnMs, documentInstantUtc: instantUtc, nowMs: Date.now() });
    const s = solarPositionForGeoreference(this.geo, at);
    const sunEnu = s.directionEnu;
    this.sunDir.set(sunEnu[0], sunEnu[1], sunEnu[2]).normalize();
    const atm = this.atmosphere;
    // The sky picture, in the scene's light unit, as half floats.
    const sky = skyEquirect(atm, this.eyeAltM, sunEnu, SKY_W, SKY_H, { steps: 24 });
    // The beam: its colour and illuminance at the eye after the air (a directional light's intensity is irradiance).
    let beam = bandsToLinearSrgb(atm, sunIrradiance(atm, this.eyeAltM, sunEnu)).map((c) => Math.max(0, c));
    // The sun's own disc and its aureole: the beam at the eye, as the disc sends it (./sunDisc).
    this.sunDisc.place(sunEnu, beam, atm, this.eyeAltM);
    // The night's part of the sky (the moon's sky, the natural sky), the stars turned and the moon placed.
    const night = this.night.placeSky(at, sunEnu, s.elevationDeg, atm, this.eyeAltM, sky, SKY_W, SKY_H);
    this.skyPicture = sky;
    const px = this.skyTexture.image.data as Uint16Array;
    for (let i = 0; i < SKY_W * SKY_H; i++) {
      for (let c = 0; c < 3; c++) px[i * 4 + c] = THREE.DataUtils.toHalfFloat(Math.min(65_000, sky[i * 3 + c]! * LIGHT_UNIT));
      px[i * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
    }
    this.skyTexture.needsUpdate = true;
    // The scene's one directional light is the sun's beam, or the moon's when the moon's is the brighter (the sun down).
    const byMoon = Math.max(...night.moonBeam) > Math.max(...beam);
    if (byMoon) beam = night.moonBeam;
    const lightEnu = byMoon ? night.moonDir : sunEnu;
    // The hour's clouds (./cloudPass): the cover observed, the shape synthetic. Their light is the beam at their own
    // height (a low sun still lights a cloud after the ground is in the Earth's shadow), the sky's light from above and
    // the ground's from below; the light on the ground under them is counted from their columns.
    const drawn = this.cloudPass.drawn;
    let cloudy: { E: number[]; through: number; covered: number[] } | null = null;
    const skyE = equirectHorizontalIrradiance(sky, SKY_W, SKY_H);
    if (drawn.volumes.length || drawn.cirrus) {
      const cloudAltM = drawn.volumes[0] ? drawn.volumes[0].baseM + 0.5 * drawn.volumes[0].thickM : drawn.cirrus!.heightM;
      const sunAtClouds = bandsToLinearSrgb(atm, sunIrradiance(atm, cloudAltM, sunEnu)).map((c) => Math.max(0, c));
      const beamAtClouds = byMoon && Math.max(...night.moonBeam) > Math.max(...sunAtClouds) ? night.moonBeam : sunAtClouds;
      const mu = Math.max(0, lightEnu[2]!);
      const under = groundLightUnderClouds(drawn.columns, beam, skyE, mu);
      if (drawn.volumes.length) cloudy = { E: under.E, through: under.beamThrough, covered: drawn.covered };
      const air = glowAir(atm), midM = 0.5 * (this.eyeAltM + cloudAltM);
      const cityUp = night.cityUp?.(drawn.volumes[0]?.baseM ?? cloudAltM) ?? null;
      this.cloudPass.setLight({
        dir: beamAtClouds === night.moonBeam ? night.moonDir : sunEnu,
        beam: beamAtClouds.map((c) => c * LIGHT_UNIT),
        sky: skyE.map((c) => c * LIGHT_UNIT),
        // The ground under the clouds gives back a share of what reaches it (an albedo of 0.15: synthetic).
        // and at night the city under them lights their bases (./nightLayer `cityGlow`).
        ground: under.E.map((c, k) => (c * 0.15 + (cityUp ? cityUp[k]! : 0)) * LIGHT_UNIT),
        fadeM: 1 / (air.betaR[1]! * Math.exp(-midM / air.HR) + air.betaMe[1]! * Math.exp(-midM / air.HM)),
      });
    }
    this.lightDir.set(...(lightEnu as [number, number, number])).normalize();
    this.treeModels.sun.value.copy(this.lightDir);
    this.shadowDirty = true;
    this.shadowBoxes = [];
    const peak = Math.max(...beam);
    for (const sun of this.suns) sun.color.setRGB(peak > 0 ? beam[0]! / peak : 1, peak > 0 ? beam[1]! / peak : 1, peak > 0 ? beam[2]! / peak : 1, THREE.LinearSRGBColorSpace);
    for (const sun of this.suns) sun.intensity = peak * LIGHT_UNIT;
    // The sky as the scene's environment: what lights a roof and a leaf from above, and what the water mirrors.
    const probe = new THREE.Scene();
    const skyCopy = new THREE.Mesh(this.sky.geometry, this.skyMaterial);
    skyCopy.frustumCulled = false;
    skyCopy.onBeforeRender = (_r, _scene, camera) => this.aimSky(camera);
    probe.add(skyCopy);
    if (drawn.volumes.length || drawn.cirrus) probe.add(this.cloudPass.probeMesh());
    this.envTarget?.dispose();
    this.envTarget = this.pmrem.fromScene(probe, 0, 0.1, 2000);
    this.scene.environment = this.envTarget.texture;
    // Exposure as an incident-light meter at the eye would set it (ISO 2720, C 250; exposure.ts): the light on level ground.
    // Under clouds the light on level ground is the cloudy sky's picture and the beam through the cover.
    const groundRgb = cloudy ? cloudy.E : xyzToLinearSrgb(groundIlluminanceXyz(atm, this.eyeAltM, sunEnu, 8, { steps: 24 }));
    // The ground under the eye rose or fell (the terrain came, the eye moved to another valley): the clouds' base follows.
    const o = this.geo.origin, groundM = this.terrain.heightAt(o.latDeg, o.lonDeg) ?? o.heightM;
    if (this.clouds && Math.abs(groundM - this.cloudGroundM) > 150) this.placeClouds();
    // At night the moon's and the natural sky's light join it, and the meter stops opening at the eye's night floor
    // (./nightLayer nightMeterLux): under 0.01 lx it once stopped reading at all, and a ride opened at night was black.
    const illuminance = 0.2126 * groundRgb[0]! + 0.7152 * groundRgb[1]! + 0.0722 * groundRgb[2]! + night.groundLux;
    this.incidentScale = incidentMeterScale(nightMeterLux(illuminance)) * 2 ** (COMPENSATION_EV + this.parts.ev);
    if (!this.shownScale) this.shownScale = this.incidentScale;
    // The same light on a capture's splats as on the ground's albedo (geo-core captureLight), in the scene's light unit.
    this.captures.setLight(groundRgb.map((c) => Math.max(0, c) * LIGHT_UNIT));
    this.sunStats = {
      instantUtc: at.toISOString(),
      timeFrom: from === "replay" ? "the instant being drawn (the track replay's clock)" : from === "document" ? "environment.solar.instantUtc" : "this computer's clock (now: the document names no instant and no replay is drawn)",
      azimuthDeg: Math.round(s.azimuthDeg * 100) / 100,
      elevationDeg: Math.round(s.elevationDeg * 100) / 100,
      model: "solar position: Meeus ch. 25 (3d-core solar.ts); sky, beam and haze: 3d-core atmosphere.ts (Rayleigh, aerosol, ozone; multiple scattering); clouds: 3d-core cloud-volume.ts",
      skyFit: atm.skyFit ? `${atm.skyFit.fittedTo} (full under ${atm.skyFit.fullDeg}°, none from ${atm.skyFit.noneDeg}°)` : "none",
      clouds: this.clouds && (drawn.volumes.length || drawn.cirrus)
        ? { ...cloudVolumeProvenance(this.clouds), pass: this.cloudPass.stats(), volumes: drawn.volumes.map((v, k) => ({ name: v.name, cover: v.cover, covered: Math.round(drawn.covered[k]! * 1000) / 1000, baseM: Math.round(v.baseM), topM: Math.round(v.baseM + v.thickM) })), cirrus: drawn.cirrus ? { cover: drawn.cirrus.cover, heightM: Math.round(drawn.cirrus.heightM) } : null, beamThrough: cloudy ? Math.round(cloudy.through * 1000) / 1000 : 1, shadows: "each layer's column of optical depth along the light's line to the fragment" }
        : this.clouds ? (this.cloudsMaking ? "being made" : `none drawn: the weather stream gives ${Math.round(this.clouds.total * 100)} % for the hour`) : "none: the document has no cloud cover (a clear sky)",
      air: this.airGiven.length ? `environment.solar: ${this.airGiven.join(", ")}; the rest standard (ASTM G-173)` : "the standard column (ASTM G-173): the document gives no air column",
      eyeAltitudeM: Math.round(this.eyeAltM),
      beamKlx: Math.round(peak * LIGHT_UNIT * 100) / 100,
      groundIlluminanceLux: Math.round(illuminance),
      exposure: this.exposureStats(),
      night: this.night.stats(),
      disc: this.sunDisc.stats(),
      quality: this.quality.stats(),
      light: byMoon ? "the moon (the sun's beam is the dimmer)" : "the sun",
      haze: `${BEER_LAMBERT ? "fitted to the model along the view (Beer–Lambert fog, mixed in linear light before the exposure)" : "fitted to the model along the view (three's squared fog: its chunk changed)"}, its extinction ×${HAZE_SCALE}`,
    };
  }

  /**
   * The frame's meter: the ground drawn small, without the sky, the buildings and the trees, and without drawing the
   * sun's shadows again, into a float target (linear light, the haze in front: the fog's chunk runs ahead of the tone
   * mapping's, which a target leaves out), and read back without waiting for the GPU. Each reading sets the exposure
   * the picture adapts toward.
   */
  private meterFrame(camera: THREE.PerspectiveCamera, now: number): void {
    if (this.meterBusy || this.meterFailed || now - this.lastMeter < METER_EVERY_MS || !(this.incidentScale > 0)) return;
    this.lastMeter = now;
    const r = this.renderer;
    // A shadow draw that is due is the view's: the meter's render, with the buildings and trees hidden, would take it
    // and leave a map with no tower in it.
    const before = { target: r.getRenderTarget(), shadows: r.shadowMap.autoUpdate, due: r.shadowMap.needsUpdate, clear: r.getClearColor(new THREE.Color()), alpha: r.getClearAlpha(), background: this.scene.background, sky: this.sky.visible };
    // Three gives the fog's colour in the output's colour space: on screen that is sRGB, where the fitted haze is handed
    // over as it is (`fitHaze`); a linear target would convert it from sRGB, and 8 became 130: the meter read the hazed
    // ground fifteen times too bright and held the picture 1.5 stops down (2026-11-07).
    const haze = this.fog.color.clone();
    this.fog.color.setRGB(this.hazeRgb[0], this.hazeRgb[1], this.hazeRgb[2], THREE.LinearSRGBColorSpace);
    // The ground and the water only: a town's buildings and trees (38,000 crowns at the Golden Gate) would make each
    // reading cost a frame, and they wear the same photo's colours.
    const features = this.group.children.filter((c) => c instanceof THREE.Group && c !== this.captures.group && c.visible);
    try {
      for (const g of features) g.visible = false;
      r.shadowMap.autoUpdate = false;
      r.shadowMap.needsUpdate = false;
      this.sky.visible = false;
      this.scene.background = null;
      r.setRenderTarget(this.meterTarget);
      r.setClearColor(0x000000, 0);
      r.clear();
      r.render(this.scene, camera);
    } finally {
      r.setRenderTarget(before.target);
      r.setClearColor(before.clear, before.alpha);
      r.shadowMap.autoUpdate = before.shadows;
      r.shadowMap.needsUpdate = before.due;
      this.scene.background = before.background;
      this.sky.visible = before.sky;
      for (const g of features) g.visible = true;
      this.fog.color.copy(haze);
    }
    this.meterBusy = true;
    r.readRenderTargetPixelsAsync(this.meterTarget, 0, 0, METER_W, METER_H, this.meterPixels)
      .then(() => {
        if (this.disposed) return;
        const px = this.meterPixels, lum: number[] = [];
        // A ground pixel is one something drew (alpha 1); its luminance in cd/m² (the scene's light unit undone).
        // Brighter than a white wall in full sun (40,000 cd/m²): a specular glint, or something that is not ground.
        let over = 0, overX = 0, overY = 0;
        for (let i = 0; i < METER_W * METER_H; i++)
          if (px[i * 4 + 3]! > 0.5) {
            const l = (0.2126 * px[i * 4]! + 0.7152 * px[i * 4 + 1]! + 0.0722 * px[i * 4 + 2]!) / LIGHT_UNIT;
            lum.push(l);
            if (l > 40_000) (over++, (overX += (i % METER_W) / METER_W), (overY += 1 - Math.floor(i / METER_W) / METER_H));
          }
        this.meterReading = meterGround(lum, METER_W * METER_H, this.incidentScale);
        const q = [...lum].sort((a, b) => a - b), at = (f: number) => Math.round(q[Math.min(q.length - 1, Math.floor(f * q.length))] ?? 0);
        this.meterSpread = { p10: at(0.1), p50: at(0.5), p90: at(0.9), p98: at(0.98), overWhite: Math.round((over / Math.max(1, lum.length)) * 1000) / 1000, overAt: over ? [Math.round((overX / over) * 100) / 100, Math.round((overY / over) * 100) / 100] : null };
        this.sunStats = { ...this.sunStats, exposure: this.exposureStats() };
      })
      .catch((e: unknown) => {
        // A GPU that cannot read a float target back: the incident meter stands, and the stats say why.
        this.meterFailed = String((e as Error)?.message ?? e);
        this.meterReading = null;
      })
      .finally(() => {
        this.meterBusy = false;
      });
  }

  /**
   * The night's meter (`NIGHT_METER_EVERY_MS`): the whole frame drawn small into a float target in linear light, read
   * back without waiting for the GPU. It sets the scale that holds the frame's brightest thousandth a stop over the
   * highlight (`nightHold`), and keeps the frame's luminances (cd/m²) for the stats: what a test of an unlit surface reads.
   */
  private nightMeterFrame(camera: THREE.PerspectiveCamera, now: number): void {
    if (this.night.uniforms.nightOn.value <= 0) {
      this.nightHold = null;
      this.nightFrame = null;
      return;
    }
    if (this.nightMeterBusy || this.nightMeterFailed || now - this.lastNightMeter < NIGHT_METER_EVERY_MS) return;
    this.lastNightMeter = now;
    const r = this.renderer;
    const points = [...this.night.points, this.sunDisc.mesh];
    const before = { target: r.getRenderTarget(), shadows: r.shadowMap.autoUpdate, due: r.shadowMap.needsUpdate, clear: r.getClearColor(new THREE.Color()), alpha: r.getClearAlpha(), points: points.map((p) => p.visible) };
    // The fog's colour in a linear target: as the ground's meter gives it (`meterFrame`).
    const haze = this.fog.color.clone();
    this.fog.color.setRGB(this.hazeRgb[0], this.hazeRgb[1], this.hazeRgb[2], THREE.LinearSRGBColorSpace);
    try {
      for (const p of points) p.visible = false;
      r.shadowMap.autoUpdate = false;
      r.shadowMap.needsUpdate = false;
      r.setRenderTarget(this.nightMeterTarget);
      r.setClearColor(0x000000, 0);
      r.clear();
      r.render(this.scene, camera);
    } finally {
      r.setRenderTarget(before.target);
      r.setClearColor(before.clear, before.alpha);
      r.shadowMap.autoUpdate = before.shadows;
      r.shadowMap.needsUpdate = before.due;
      points.forEach((p, i) => (p.visible = before.points[i]!));
      this.fog.color.copy(haze);
    }
    this.nightMeterBusy = true;
    r.readRenderTargetPixelsAsync(this.nightMeterTarget, 0, 0, NIGHT_METER_W, NIGHT_METER_H, this.nightMeterPixels)
      .then(() => {
        if (this.disposed) return;
        const px = this.nightMeterPixels, n = NIGHT_METER_W * NIGHT_METER_H, lum = new Float64Array(n);
        for (let i = 0; i < n; i++) lum[i] = Math.max(0, 0.2126 * px[i * 4]! + 0.7152 * px[i * 4 + 1]! + 0.0722 * px[i * 4 + 2]!) / LIGHT_UNIT;
        lum.sort();
        const at = (f: number) => lum[Math.min(n - 1, Math.floor(f * n))]!;
        const bright = at(1 - NIGHT_CLIP_SHARE);
        this.nightHold = bright > 0 ? lightsScale(bright / 2 ** NIGHT_OVER_EV) : Infinity;
        const r3 = (v: number) => Number(v.toPrecision(3));
        this.nightFrame = { p50: r3(at(0.5)), p90: r3(at(0.9)), p99: r3(at(0.99)), p995: r3(bright), max: r3(lum[n - 1]!) };
        this.sunStats = { ...this.sunStats, exposure: this.exposureStats() };
      })
      .catch((e: unknown) => {
        this.nightMeterFailed = String((e as Error)?.message ?? e);
        this.nightHold = null;
      })
      .finally(() => {
        this.nightMeterBusy = false;
      });
  }

  private exposureStats(): Record<string, unknown> {
    const m = this.meterReading;
    return {
      meter: `incident, ISO 2720 C 250, +${COMPENSATION_EV} EV; brought down where the frame's brightest ground (2 %: the sun's specular glints are let clip, as a camera clips them) would pass sRGB 240${this.meterFailed ? ` (the frame's meter failed: ${this.meterFailed})` : ""}`,
      by: this.bySky ? "the sky ahead" : this.byLights ? (this.nightHold !== null ? "the lights in the frame" : "lit windows") : (m?.by ?? "light"),
      // The night's meter: the whole frame's luminances (cd/m², without the lamps' and the stars' points).
      // What the curve makes of the frame's median and of its 99th percentile at the exposure shown (linear, 0 to 1).
      ...(this.nightFrame ? { nightFrameDrawn: { p50: Number(pictureToneGrey(this.nightFrame.p50! * this.shownScale, this.shownScale).toPrecision(3)), p99: Number(pictureToneGrey(this.nightFrame.p99! * this.shownScale, this.shownScale).toPrecision(3)) } } : {}),
      ...(this.nightFrame ? { nightFrameCdM2: this.nightFrame, nightMeter: `the frame's brightest ${NIGHT_CLIP_SHARE * 100} % held ${NIGHT_OVER_EV} stop over the highlight; no further down than a lit window ${LIT_WINDOW_OVER_EV} stops over it` } : {}),
      ...(this.nightMeterFailed ? { nightMeterFailed: this.nightMeterFailed } : {}),
      evFromLight: m ? Math.round(m.ev * 100) / 100 : 0,
      ...(m ? { groundHighlightCdM2: Math.round(m.highlightCdM2), groundShare: Math.round(m.groundShare * 100) / 100 } : {}),
      ...(this.meterSpread ? { groundCdM2: this.meterSpread } : {}),
      toneMappingExposure: Math.round((this.shownScale / LIGHT_UNIT) * 1000) / 1000,
      toneCurve: this.parts.tone === "aces" ? (PICTURE_TONE ? "ACES Filmic by day; as the exposure opens past daylight's, the photoreceptor's curve on luminance (./groundMeter pictureToneGrey)" : "ACES Filmic (three.js)") : `${this.parts.tone} (a measure's)`,
    };
  }

  /** The haze along the camera's view, from the model, as the scene's fog: L = L₀·T + L∞·(1 − T). */
  private fitHaze(camera: THREE.PerspectiveCamera): void {
    const f = new THREE.Vector3();
    camera.getWorldDirection(f);
    const h = hazeFit(this.atmosphere, this.eyeAltM, [f.x, f.y, f.z], [this.sunDir.x, this.sunDir.y, this.sunDir.z], HAZE_FIT_M, { steps: 24 });
    const L = h.inscatterLinearSrgb;
    // Three hands the fog's colour to the shader in the output's colour space (it expects the fog mixed after the sRGB
    // encoding); the fog here is mixed in linear light (BEER_LAMBERT), so the colour is given in that space and passes
    // through unchanged. Given as linear, it was encoded on the way (5.9 → 2.2) and the far ground came out grey-black.
    this.hazeRgb = [L[0] * LIGHT_UNIT, L[1] * LIGHT_UNIT, L[2] * LIGHT_UNIT];
    this.fog.color.setRGB(this.hazeRgb[0], this.hazeRgb[1], this.hazeRgb[2], this.renderer.outputColorSpace);
    // Scene units are mm. Three's squared fog, if its chunk could not be changed, matches T at the fitted distance.
    const betaPerMm = h.extinctionPerM / 1000;
    this.fog.density = HAZE_SCALE * this.parts.haze * (BEER_LAMBERT ? betaPerMm : Math.sqrt(betaPerMm / Math.max(1, h.distanceM * 1000)));
    this.night.setHaze(HAZE_SCALE * betaPerMm);
    // The lobe: the same fit at the camera's pitch toward the sun's bearing, across it and away from it (./cityLight
    // `hazeLobe`), as a factor on the colour along the view.
    const s = this.sunDir, flat = Math.hypot(s.x, s.y), pitch = Math.max(-0.99, Math.min(0.99, f.z)), level = Math.sqrt(1 - pitch * pitch);
    const [ux, uy] = flat > 1e-3 ? [s.x / flat, s.y / flat] : [1, 0];
    const fits = ([[ux, uy], [-uy, ux], [-ux, -uy]] as const).map(([x, y]) => {
      const d = [x * level, y * level, pitch];
      return [d[0]! * s.x + d[1]! * s.y + d[2]! * s.z, hazeFit(this.atmosphere, this.eyeAltM, d, [s.x, s.y, s.z], HAZE_FIT_M, { steps: 12 }).inscatterLinearSrgb] as const;
    });
    const lobe = this.parts.hazeLobe ? hazeLobe(fits, L) : { a: [1, 1, 1], b: [0, 0, 0], c: [0, 0, 0] };
    this.haze.hazeA.value.fromArray(lobe.a);
    this.haze.hazeB.value.fromArray(lobe.b);
    this.haze.hazeC.value.fromArray(lobe.c);
    const g = (k: number) => Math.round((fits[k]![1][1]! / Math.max(1e-9, L[1]!)) * 100) / 100;
    this.hazeLobeStats = { towardSun: g(0), across: g(1), away: g(2), note: "the haze's in-scatter (green) toward the sun's bearing, across it and away from it, over the view's, at the camera's pitch: 3d-core atmosphere.ts hazeFit" };
  }

  /**
   * A tile is in flight, and holds its layer's slot, only while its file comes (`get`). Building its meshes waits for
   * the captures, the photo and the fine terrain under it (up to 40 s); when it held the slot through them, a ride over
   * Hong Kong drew 7 building tiles in minutes (2026-11-07).
   */
  private load<T>(map: Map<string, FeatureTile>, t: TileCoord, now: number, get: () => Promise<T>, build: (got: T) => Promise<FeatureTile>, opts: { urgent?: boolean; file?: (got: T, tile: FeatureTile) => void } = {}): void {
    const k = tileKey(t);
    const have = map.get(k);
    if (have && have.state !== "waiting" && !(have.state === "failed" && now - (have.failedAt ?? now) >= FEATURE_LET_GO_MS)) {
      have.usedAt = now;
      return;
    }
    const flying = this.inflight.get(map) ?? 0;
    // A tile a walker's ground asks for is not held behind the view's queue: the walker stands among its buildings.
    if (!opts.urgent && flying >= (map === this.buildings ? MAX_BUILDING_TILES_QUEUED : MAX_TILE_INFLIGHT)) return;
    const tile: FeatureTile = { state: "loading", usedAt: now, askedAt: Math.round(now) };
    map.set(k, tile);
    this.inflight.set(map, flying + 1);
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      this.inflight.set(map, (this.inflight.get(map) ?? 1) - 1);
    };
    get()
      .then((got) => {
        release();
        tile.fileAt = Math.round(performance.now());
        if (!this.disposed) opts.file?.(got, tile);
        return build(got);
      })
      .then((made) => {
        if (this.disposed) return disposeGroup(made.group);
        Object.assign(tile, made, { usedAt: tile.usedAt, readyAt: Math.round(performance.now()), footprints: undefined, file: undefined });
        if (made.group) {
          made.group.visible = !this.hiddenLayers.has(map === this.buildings ? "buildings" : "trees");
          this.group.add(made.group);
          this.shadowDirty = true;
        }
      })
      .catch((e: Error) => Object.assign(tile, { state: "failed", error: e.message, failedAt: performance.now() }))
      .finally(release);
  }

  /** The layers a person hid (`setLayerShown`): their tiles stay loaded and are not drawn. */
  private readonly hiddenLayers = new Set<PhotorealLayer>();
  /** The cloud cover the document gives for the hour: what `clouds` shows again. */
  private cloudsGiven: CloudCover | null = null;

  /**
   * Show or hide one layer of the photoreal ground (the viewer's world layers, ./Viewport `setWorldLayer`): the
   * buildings, the trees or the clouds. A hidden layer casts no shadow, and hidden buildings stop no walker
   * (`buildingsIn` gives none); its tiles stay held, so showing it again draws at once.
   */
  setLayerShown(layer: PhotorealLayer, on: boolean): void {
    if (on === !this.hiddenLayers.has(layer)) return;
    if (on) this.hiddenLayers.delete(layer);
    else this.hiddenLayers.add(layer);
    if (layer === "clouds") {
      this.clouds = on ? this.cloudsGiven : null;
      this.placeClouds();
      this.lastSun = -Infinity;
      return;
    }
    for (const tile of (layer === "buildings" ? this.buildings : this.trees).values()) if (tile.group) tile.group.visible = on;
    this.shadowDirty = true;
    this.footDirty = true;
  }

  layerShown(layer: PhotorealLayer): boolean {
    return !this.hiddenLayers.has(layer);
  }

  private cull(map: Map<string, FeatureTile>, keep: Set<string>, now: number): void {
    for (const [k, t] of map) {
      // Kept for a while out of range (hysteresis: a camera that turns back does not reload them).
      if (keep.has(k) || t.state === "loading" || now - t.usedAt < 20_000) continue;
      if (t.group) this.group.remove(t.group), disposeGroup(t.group), (this.shadowDirty = true);
      if (map === this.buildings) (this.occluders.remove(k), this.skies.remove(k), this.setFoot(k, []));
      map.delete(k);
    }
  }

  /**
   * A tile's buildings, as the platform filled them (`BUILDINGS_SOURCE`), as solids standing on the fine terrain, roofs
   * wearing their orthophoto. Where the platform cannot fill the tile (a signed-out host, a spent budget), OSM's own
   * footprints are drawn, and the stats say the tile is not filled.
   */
  private fetchBuildings(t: TileCoord): Promise<{ filled: BuildingsTile | null; all: BuildingPart[] }> {
    return keptBuildingsFile(tileKey(t), () => this.readBuildings(t));
  }

  private async readBuildings(t: TileCoord): Promise<{ filled: BuildingsTile | null; all: BuildingPart[] }> {
    const filledRes = await groundFetch("buildings", groundDoorPath(BUILDINGS_SOURCE, tileKey(t)), undefined, FEATURE_LET_GO_MS).catch(() => null);
    if (filledRes?.ok) {
      const filled = (await filledRes.json()) as BuildingsTile;
      return { filled, all: filled.parts };
    }
    const res = await groundFetch("buildings", groundDoorPath(OSM_BUILDINGS_SOURCE, tileKey(t)), undefined, FEATURE_LET_GO_MS);
    if (!res.ok) throw new Error(`buildings ${tileKey(t)}: HTTP ${filledRes?.status ?? 0} filled, HTTP ${res.status} OSM`);
    return { filled: null, all: osmBuildings(await res.json()) };
  }

  /** The frame (its animation frame's time) a tile's meshes were last built in. */
  private meshFrameAt = -1;
  /**
   * Resolves at the start of a frame no other tile's meshes were built in, so a city's tiles that land together are
   * built over as many frames. A hidden page draws no frames: there it goes on after a quarter of a second.
   */
  private async meshTurn(): Promise<void> {
    for (;;) {
      const at = await Promise.race([new Promise<number>((r) => requestAnimationFrame(r)), sleep(250).then(() => -2)]);
      if (at === -2 || at !== this.meshFrameAt) {
        this.meshFrameAt = at;
        return;
      }
    }
  }

  private async buildingTile(t: TileCoord, { filled, all }: { filled: BuildingsTile | null; all: BuildingPart[] }): Promise<FeatureTile> {
    const waitFrom = performance.now();
    // A building a capture shows is not modelled over it (the capture's manifests are read first, or given up on).
    await Promise.race([this.captures.ready, sleep(15_000)]);
    const capturesAt = performance.now();
    const { parts, structure } = this.standingParts(all.filter((p) => {
      const [lat, lon] = p.outline.reduce(([a, b], [y, x]) => [a + y / p.outline.length, b + x / p.outline.length], [0, 0]);
      return !this.captures.covers(lat, lon, "buildings");
    }));
    // The terrain's photo over the tile (shared with the ground's tiles: never disposed here), its cut in the roofs' uv.
    // A tile round a walker waits for it briefly: its roofs are not what a walker sees, its walls are.
    const over = await this.photoOver(t, this.asked.has(tileKey(t)) ? PHOTO_WAIT_ASKED_MS : PHOTO_WAIT_MS);
    const roofTexture = over?.texture ?? null;
    const photoAt = performance.now();
    // A building stands on the ground under it: where the ground drawn there is zoom 15 or finer, it waits for that
    // tile's heights, or it would float or sink. Where the drawn ground is coarser (far off), it stands at once on the
    // finest held, which is the ground the eye sees there: waiting for a zoom-15 tile the view does not draw held each
    // far tile 20 s, 12.8 s a tile on average over the harbour's 292 tiles (2026-11-08, r1).
    const centre = tileCentre(t);
    for (let i = 0; i < 40 && (this.terrain.drawnZoomAt(centre.latDeg, centre.lonDeg) ?? 0) >= 15 && this.terrain.heightAt(centre.latDeg, centre.lonDeg, 15) === undefined; i++) await sleep(500);
    // How long the tile waited for the captures, its photo and its ground, and how long its meshes took on this thread
    // (summed over the tiles in the stats: `waitMs`, `meshMs`).
    const meshFrom = performance.now();
    const origin = geodeticToEnu(centre, this.geo.origin);
    const walls: number[] = [], roofs: number[] = [], roofUv: number[] = [], colours: number[] = [], windows: number[] = [], facade: number[] = [], facadeStyles: number[] = [], facadeTints: number[] = [], facadeWears: number[] = [], facadePodiums: number[] = [], facadeShops: number[] = [], facadeTops: number[] = [];
    // The walls that hide the sky (every building's), and the walls that get each its sky: their first vertex, mesh and foot.
    const occluding: Array<{ a: [number, number]; b: [number, number]; top: number }> = [];
    // The walls that stand on the ground, for the ground's field at their feet (./cityLight `footTerm`): their run and height (m).
    const footing: Array<{ a: [number, number]; b: [number, number]; h: number }> = [];
    const skyWalls: Array<{ start: number; mesh: ReturnType<typeof buildingMesh>; footZ: number }> = [];
    // The photo walls' vertices (./facadePhotos): index into `walls`, then u and v in the atlas.
    const photoVertices: number[] = [];
    const instantMs = this.drawnMs ?? (this.solar?.instantUtc ? Date.parse(this.solar.instantUtc) : Date.now());
    const counts: Record<string, number> = {
      buildings: parts.length,
      structureEnvelopes: structure.envelopes.size,
      heightObserved: 0,
      heightDerived: 0,
      heightSynthetic: 0,
      heightLidar: 0,
      roofTagged: 0,
      roofFitted: 0,
      roofDefault: 0,
      unplaced: 0,
      filled: filled ? 1 : 0,
      overture: filled?.overture ? 1 : 0,
    };
    // The parts of one building stand on one ground, the lowest under any of them (OSM's rule: a part's heights are over
    // its building's ground), so a stepped tower's setbacks and a tower on its podium meet on a slope.
    let grounds = parts.map((p) => groundUnder(this.terrain, p));
    // A part over ground the terrain does not hold yet (a bridge's tower over the strait, while the water's tile
    // comes) waits for it, 20 s at most. It was dropped for good: on production the Golden Gate's towers and roadway
    // were not drawn in a document that opened at the bridge (692 parts unplaced, 2026-11-25).
    for (let i = 0; i < 40 && !this.disposed && grounds.some((g) => g === undefined); i++) {
      await sleep(500);
      grounds = parts.map((p) => groundUnder(this.terrain, p));
    }
    // One tile's meshes a frame, and a dense tile's over several (`MESH_SLICE_MS` each): tiles that came together were
    // built in one frame, 100 to 200 ms, and the view stuttered at 47 to 50 frames a second over a city (2026-11-26).
    let turnedMs = 0, sliceFrom = performance.now();
    const turn = async () => {
      const t0 = performance.now();
      await this.meshTurn();
      sliceFrom = performance.now();
      turnedMs += sliceFrom - t0;
    };
    await turn();
    // What still has none stands on the lowest ground the tile's other parts stand on (assumed, and counted); the parts
    // of one building on the lowest under any of them (geo-core `seatParts`, the rule a walker's ground uses too).
    const { seated, assumed } = seatParts(parts, grounds);
    counts.groundAssumed = assumed;
    // The parts as drawn, with their seats: what a walker's ground is built from (`buildingsIn`, ./matrixGround).
    const drawnParts: SeatedPart[] = [];
    // The podiums under towers (geo-core `towersOnPodiums`): their ground storeys are shopfronts.
    const podiums = towersOnPodiums(parts);
    for (const [i, p] of parts.entries()) {
      if (performance.now() - sliceFrom > MESH_SLICE_MS) await turn();
      const seat = seated[i];
      if (seat === undefined) {
        counts.unplaced!++;
        continue;
      }
      drawnParts.push(seat);
      counts[p.provenance.height === "observed" ? "heightObserved" : p.provenance.height === "derived" ? "heightDerived" : "heightSynthetic"]!++;
      if (p.provenance.heightRule.startsWith("LiDAR")) counts.heightLidar!++;
      counts[p.provenance.roof === "observed" ? "roofTagged" : p.provenance.roof === "derived" ? "roofFitted" : "roofDefault"]!++;
      if (p.provenance.roofRule?.includes("steeper than a roof")) counts.roofFallen = (counts.roofFallen ?? 0) + 1;
      if (p.provenance.roof === "synthetic" && p.roofShape !== "flat") counts["roof by region synthetic"] = (counts["roof by region synthetic"] ?? 0) + 1;
      const dataset = p.id.startsWith("overture/") ? p.provenance.footprintSource.split(" (")[0]! : "OpenStreetMap";
      counts[`footprints ${dataset}`] = (counts[`footprints ${dataset}`] ?? 0) + 1;
      const toFp = (ring: Array<[number, number]>): Vec2[] =>
        ring.map(([lat, lon]) => {
          const q = geodeticToEnu({ latDeg: lat, lonDeg: lon, heightM: 0 }, this.geo.origin);
          return [q[0] - origin[0], q[1] - origin[1]];
        });
      const fp = toFp(p.outline);
      // A part the LiDAR measured keeps its top where the survey saw it; any other stands on its lowest terrain.
      const stood = { part: seat.part, baseM: seat.seatM };
      const [, , baseZ] = geodeticToEnu({ latDeg: p.outline[0]![0], lonDeg: p.outline[0]![1], heightM: stood.baseM }, this.geo.origin);
      const uv = (x: number, y: number): Vec2 => {
        const g = enuToGeodetic([x + origin[0], y + origin[1], 0], this.geo.origin);
        const [u, v] = tileUv(t, g.latDeg, g.lonDeg);
        return over ? [over.offset[0] + u * over.scale, over.offset[1] + (1 - v) * over.scale] : [u, 1 - v];
      };
      // Courtyards are cut out of the roof, with their own walls.
      const mesh = buildingMesh(stood.part, fp, baseZ - origin[2], uv, p.holes.map(toFp));
      // Its walls hide the sky from its neighbours' (./cityLight), up to its top, in the georeference's frame.
      const topZ = baseZ + stood.part.wallHeightM + stood.part.roofHeightM;
      for (const w of mesh.walls) occluding.push({ a: [w.a[0] + origin[0], w.a[1] + origin[1]], b: [w.b[0] + origin[0], w.b[1] + origin[1]], top: topZ });
      // A part raised over the ground (a deck, an overhang: its walls start 3 m up or more) has no foot on it.
      if (stood.part.minHeightM < 3) for (const w of mesh.walls) footing.push({ a: [w.a[0] + origin[0], w.a[1] + origin[1]], b: [w.b[0] + origin[0], w.b[1] + origin[1]], h: topZ - baseZ });
      skyWalls.push({ start: walls.length / 3, mesh, footZ: baseZ + stood.part.minHeightM });
      // A roof under a mapped deck wears its own colour there, not the deck's orthophoto; an underside, the walls'.
      const roof = roofUnderDecks(p, mesh, (x, y) => {
        const g = enuToGeodetic([x + origin[0], y + origin[1], 0], this.geo.origin);
        return [g.latDeg, g.lonDeg];
      });
      if (p.deck) counts.decks = (counts.decks ?? 0) + 1;
      if (roof.under.length) counts.roofTrianglesUnderDeck = (counts.roofTrianglesUnderDeck ?? 0) + roof.under.length / 9;
      // The walls a capture's photos saw wear the photo (facades.json: the wall by its footprint edge, checked by its start).
      const photo = this.captures.facades.forPart(p.id, instantMs);
      if (photo) {
        const { uvs, matched, listed } = photoVertexUvs(photo, mesh, (lat, lon) => toFp([[lat, lon]])[0]!);
        const first = walls.length / 3;
        for (let i = 0; i < uvs.length; i += 3) photoVertices.push(first + uvs[i]!, uvs[i + 1]!, uvs[i + 2]!);
        counts.facadePhotoBuildings = (counts.facadePhotoBuildings ?? 0) + (matched ? 1 : 0);
        counts.facadePhotoWalls = (counts.facadePhotoWalls ?? 0) + matched;
        counts.facadePhotoWallsUnmatched = (counts.facadePhotoWallsUnmatched ?? 0) + listed - matched;
      }
      walls.push(...mesh.wall, ...mesh.under, ...roof.under);
      roofs.push(...roof.roof);
      roofUv.push(...roof.roofUv);
      // Its façade (geo-core facade-style.ts): the wall's albedo and its windows' grid, from its tags or by its use.
      const style = facadeStyle(p, { tower: podiums.get(p.id), structure: structure.members.has(p.id) });
      counts[`facade ${style.kind}`] = (counts[`facade ${style.kind}`] ?? 0) + 1;
      counts[`wall ${style.provenance.wall}`] = (counts[`wall ${style.provenance.wall}`] ?? 0) + 1;
      counts[`storeys ${style.provenance.storeys}`] = (counts[`storeys ${style.provenance.storeys}`] ?? 0) + 1;
      const seed = idNumber(p.id);
      if (style.family) counts[`family ${style.family}`] = (counts[`family ${style.family}`] ?? 0) + 1;
      const [cr, cg, cb] = style.wall;
      for (let i = 0; i < (mesh.wall.length + mesh.under.length) / 3; i++) colours.push(cr, cg, cb);
      // The glass's daylight tint and the bands (./facadeMaterial `facadeTint`: every n bays + the band's factor).
      const [gr, gg, gb] = style.glass;
      // A light well is coded below 0 (its width in hundredths, then its factor), a band above (./facadeMaterial).
      const bandCode = style.well ? -(Math.round(style.well.width * 100) + Math.min(0.99, style.well.factor)) : style.band ? style.band.everyBays + Math.min(0.99, style.band.factor) : 0;
      // Each wall vertex: along its wall, up from the building's foot, the wall's length, the building's number.
      const foot = baseZ - origin[2] + stood.part.minHeightM;
      // A parapet on a flat roof (geo-core `parapet`, synthetic); the wall's top over its foot, the parapet's included,
      // is where the run-off streaks start (./facadeMaterial `facadeTop`); a podium is its lowest metres (`facadePodium`).
      const para = parapet(p);
      const roofTop = stood.part.wallHeightM + stood.part.roofHeightM;
      const topAbove = roofTop - stood.part.minHeightM + (para?.heightM ?? 0);
      const pod = style.podium ? [style.podium.topM, ...style.podium.wall] : [0, 0, 0, 0];
      if (style.podium) counts["podium synthetic"] = (counts["podium synthetic"] ?? 0) + 1;
      // Its shopfronts (geo-core `Shopfront`: tagged shop, a tower on it, or the made-up podium): `facadeShop`.
      const shop = style.shopfront ? [style.shopfront.topM, style.shopfront.storeyM, style.shopfront.unitM, style.shopfront.mullionM] : [0, 0, 0, 0];
      if (style.shopfront) counts[`shopfront ${style.shopfront.provenance.shop}`] = (counts[`shopfront ${style.shopfront.provenance.shop}`] ?? 0) + 1;
      for (let v = 0; v < mesh.wall.length / 3; v++) {
        const wall = mesh.walls[mesh.wallEdge[Math.floor(v / 3)]!]!;
        facade.push(mesh.wallSt[v * 2]!, mesh.wall[v * 3 + 2]! - foot, wall.lengthM, seed);
        facadeStyles.push(style.storeyM, style.bayM, style.glassWidth, style.glassHeight);
        facadeTints.push(gr, gg, gb, bandCode);
        facadeWears.push(style.wear.streaks, style.wear.storeyTone, style.wear.balcony, style.wear.panel);
        facadePodiums.push(...pod);
        facadeShops.push(...shop);
        facadeTops.push(topAbove);
      }
      if (style.wear !== NO_WEAR) counts["wear synthetic"] = (counts["wear synthetic"] ?? 0) + 1;
      for (let i = 0; i < (mesh.under.length + roof.under.length) / 3; i++) facade.push(0, 0, 0, seed), facadeStyles.push(1, 1, 0, 0), facadeTints.push(0, 0, 0, 0), facadeWears.push(0, 0, 0, 0), facadePodiums.push(0, 0, 0, 0), facadeShops.push(0, 0, 0, 0), facadeTops.push(0);
      const [rr, rg, rb] = roofColour(p);
      for (let i = 0; i < roof.under.length / 3; i++) colours.push(rr, rg, rb);
      // Its windows' rule at night (./nightLayer): 0 none, 1 a home's, 2 a workplace's; an underside has none.
      const cls = style.kind === "blank" ? "none" : windowClass(p.use);
      const w = cls === "none" ? 0 : cls === "work" ? 2 : 1;
      for (let i = 0; i < mesh.wall.length / 3; i++) windows.push(w);
      for (let i = 0; i < (mesh.under.length + roof.under.length) / 3; i++) windows.push(0);
      // The parapet: the roof's edge walls raised by its height, in the wall's finish with no windows, and the same
      // walls facing in (a reversed winding), so it shades the roof's edge; courtyards' edges too.
      if (para) {
        const pm = buildingMesh({ minHeightM: roofTop, wallHeightM: roofTop + para.heightM, roofHeightM: 0, roofShape: "flat", roofDirectionDeg: null, roofAcross: false }, fp, baseZ - origin[2], uv, p.holes.map(toFp));
        for (const inward of [false, true]) {
          for (let tri = 0; tri < pm.wall.length / 9; tri++) {
            const wall = pm.walls[pm.wallEdge[tri]!]!;
            for (const k of inward ? [0, 2, 1] : [0, 1, 2]) {
              const v = tri * 3 + k;
              walls.push(pm.wall[v * 3]!, pm.wall[v * 3 + 1]!, pm.wall[v * 3 + 2]!);
              colours.push(cr, cg, cb);
              facade.push(pm.wallSt[v * 2]!, pm.wall[v * 3 + 2]! - foot, wall.lengthM, seed);
              facadeStyles.push(3, 3, 0, 0);
              facadeTints.push(0, 0, 0, 0);
              facadeWears.push(style.wear.streaks, 0, 0, 0);
              facadePodiums.push(0, 0, 0, 0);
              facadeShops.push(0, 0, 0, 0);
              facadeTops.push(topAbove);
              windows.push(0);
            }
          }
        }
        counts["parapet synthetic"] = (counts["parapet synthetic"] ?? 0) + 1;
      }
      // A plant room on a tall flat roof whose top nothing measured (geo-core `roofPlant`, synthetic): a smaller prism of
      // the footprint about its centre, in the wall's finish, with no windows; its roof wears the photo.
      const plant = roofPlant(p);
      const box = plant ? plantFootprint(fp, plant.scale) : null;
      if (plant && box) {
        const top = stood.part.wallHeightM + stood.part.roofHeightM;
        const pm = buildingMesh({ minHeightM: top, wallHeightM: top + plant.heightM, roofHeightM: 0, roofShape: "flat", roofDirectionDeg: null, roofAcross: false }, box, baseZ - origin[2], uv);
        walls.push(...pm.wall);
        roofs.push(...pm.roof);
        roofUv.push(...pm.roofUv);
        for (let v = 0; v < pm.wall.length / 3; v++) {
          const wall = pm.walls[pm.wallEdge[Math.floor(v / 3)]!]!;
          colours.push(cr, cg, cb);
          facade.push(pm.wallSt[v * 2]!, pm.wall[v * 3 + 2]! - foot, wall.lengthM, seed);
          facadeStyles.push(3, 3, 0, 0);
          facadeTints.push(0, 0, 0, 0);
          facadeWears.push(style.wear.streaks, 0, 0, 0);
          facadePodiums.push(0, 0, 0, 0);
          facadeShops.push(0, 0, 0, 0);
          facadeTops.push(top + plant.heightM - stood.part.minHeightM);
          windows.push(0);
        }
        counts["roofPlant synthetic"] = (counts["roofPlant synthetic"] ?? 0) + 1;
      }
    }
    // Each wall's sky: its tile's buildings and those of the tiles already loaded round it (./cityLight).
    const skyFrom = performance.now();
    this.occluders.add(tileKey(t), occluding);
    this.setFoot(tileKey(t), footing);
    const skyD = new Float32Array((walls.length / 3) * 4), skyH = new Float32Array((walls.length / 3) * 4);
    // Every wall of the tile, with the vertices that carry its sky: a tile that loads later queues them again (SkyKeeper).
    const kept: KeptWall[] = [], keptVertices: number[][] = [];
    for (const { start, mesh, footZ } of skyWalls) {
      const first = kept.length;
      for (const w of mesh.walls) {
        kept.push({ a: [w.a[0] + origin[0], w.a[1] + origin[1]], b: [w.b[0] + origin[0], w.b[1] + origin[1]], footZ });
        keptVertices.push([]);
      }
      for (let v = 0; v < mesh.wall.length / 3; v++) keptVertices[first + mesh.wallEdge[Math.floor(v / 3)]!]!.push(start + v);
    }
    const skyAttrs: THREE.BufferAttribute[] = [];
    const put = (wall: number, s: Sky) => {
      for (const v of keptVertices[wall]!) (skyD.set(s.d, v * 4), skyH.set(s.h, v * 4));
    };
    kept.forEach((w, i) => {
      const s = wallSky(this.occluders, w.a, w.b, w.footZ);
      for (const d of s.d) counts[d > 0 ? "skyRaysMet" : "skyRaysOpen"] = (counts[d > 0 ? "skyRaysMet" : "skyRaysOpen"] ?? 0) + 1;
      put(i, s);
    });
    // The tiles already built within reach of this one have its walls to see now (queued, a budget a frame).
    this.skies.add(tileKey(t), kept, (wall, s) => {
      put(wall, s);
      for (const a of skyAttrs) a.needsUpdate = true;
    });
    counts.skyMs = Math.round(performance.now() - skyFrom);
    const group = new THREE.Group();
    group.name = `buildings ${tileKey(t)}`;
    group.position.set(origin[0] * 1000, origin[1] * 1000, origin[2] * 1000);
    const mm = (a: number[]) => new THREE.Float32BufferAttribute(a.map((v) => v * 1000), 3);
    if (walls.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", mm(walls));
      g.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
      g.setAttribute("windowClass", new THREE.Float32BufferAttribute(windows, 1));
      g.setAttribute("facade", new THREE.Float32BufferAttribute(facade, 4));
      g.setAttribute("facadeStyle", new THREE.Float32BufferAttribute(facadeStyles, 4));
      g.setAttribute("facadeTint", new THREE.Float32BufferAttribute(facadeTints, 4));
      g.setAttribute("facadeWear", new THREE.Float32BufferAttribute(facadeWears, 4));
      g.setAttribute("facadePodium", new THREE.Float32BufferAttribute(facadePodiums, 4));
      g.setAttribute("facadeShop", new THREE.Float32BufferAttribute(facadeShops, 4));
      g.setAttribute("facadeTop", new THREE.Float32BufferAttribute(facadeTops, 1));
      skyAttrs.push(new THREE.BufferAttribute(skyD, 4), new THREE.BufferAttribute(skyH, 4));
      g.setAttribute("facadeSkyD", skyAttrs[0]!);
      g.setAttribute("facadeSkyH", skyAttrs[1]!);
      // Only a tile with a photo wall carries `facadePhoto`; every other wall reads (0, 0, 0, 1): no photo.
      if (photoVertices.length) {
        const ph = new Float32Array((walls.length / 3) * 4);
        for (let i = 0; i < photoVertices.length; i += 3) ph.set([photoVertices[i + 1]!, photoVertices[i + 2]!, 1, 0], photoVertices[i]! * 4);
        g.setAttribute("facadePhoto", new THREE.BufferAttribute(ph, 4));
      }
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, this.wallMaterial());
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }
    if (roofs.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", mm(roofs));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(roofUv, 2));
      g.computeVertexNormals();
      // A roof wears its tile's photo, un-developed into albedo as the ground's is.
      const material = this.night.lit(sunHaze(photoAsAlbedo(new THREE.MeshStandardMaterial({ map: roofTexture, color: roofTexture ? 0xffffff : 0x8c8680, roughness: 0.8 }), "roof-photo"), this.haze, this.cloudPass.shadow));
      material.userData.sharedMap = true;
      const m = new THREE.Mesh(g, material);
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }
    // A suspension bridge's cables, suspenders and trusses, which neither OSM nor the LiDAR holds (geo-core
    // suspension-bridge.ts: from its published dimensions): the members whose middle is over this tile.
    const steel = this.bridgeSteel(t, origin);
    if (steel) (group.add(steel.mesh), (counts["bridge members"] = steel.members));
    const credits = filled?.credits ?? [
      { dataset: "database", licence: OSM_BUILDINGS_SOURCE.licence, credit: `${OSM_BUILDINGS_SOURCE.attribution}. A database under the Open Database License (ODbL 1.0)`, parts: all.length },
      { dataset: "OpenStreetMap", licence: OSM_BUILDINGS_SOURCE.licence, credit: OSM_BUILDINGS_SOURCE.attribution, parts: all.length },
    ];
    const meshMs = Math.round(performance.now() - meshFrom - turnedMs), waitMs = Math.round(meshFrom - waitFrom);
    // The wait in parts: the captures' manifests, the photo over the tile, the fine ground under it.
    const waits = { waitCapturesMs: Math.round(capturesAt - waitFrom), waitPhotoMs: Math.round(photoAt - capturesAt), waitGroundMs: Math.round(meshFrom - photoAt) };
    return { state: "ready", group, parts: drawnParts, stats: { ...counts, roofTextured: roofTexture ? 1 : 0, waitMs, ...waits, meshMs }, provenance: filled?.provenance ?? null, credits, usedAt: 0 };
  }

  private readonly bridgeMembersOf = new Map<BridgeModel, BridgeMember[]>();
  private steelMat: THREE.MeshStandardMaterial | null = null;
  /** The bridge models within reach of the scene (geo-core bridge-models.ts), and the mapped parts they stand in for. */
  private readonly bridges: BridgeModel[];
  private readonly bridgeReplaces: Set<string>;
  /** A model's point in the scene's frame (m). */
  private bridgeEnu(b: BridgeModel, p: BridgeMember["a"]): [number, number, number] {
    const [latDeg, lonDeg, heightM] = b.point(p);
    const q = geodeticToEnu({ latDeg, lonDeg, heightM }, this.geo.origin);
    return [q[0], q[1], q[2]];
  }
  /**
   * The members of the bridges drawn from their dimensions over a tile (geo-core bridge-models.ts), as painted prisms
   * about the tile's origin (ENU m); null where none. A member is in the tile its middle is over.
   */
  private bridgeSteel(t: TileCoord, origin: readonly number[]): { mesh: THREE.Mesh; members: number } | null {
    const pos: number[] = [], colours: number[] = [];
    let members = 0;
    for (const b of this.bridges) {
      let all = this.bridgeMembersOf.get(b);
      if (!all) this.bridgeMembersOf.set(b, (all = b.members()));
      for (const m of all) {
        const mid = b.point([(m.a[0] + m.b[0]) / 2, (m.a[1] + m.b[1]) / 2, 0]);
        const [u, v] = tileUv(t, mid[0], mid[1]);
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const pa = this.bridgeEnu(b, m.a), pb = this.bridgeEnu(b, m.b);
        const prism = memberPrism([pa[0] - origin[0]!, pa[1] - origin[1]!, pa[2] - origin[2]!], [pb[0] - origin[0]!, pb[1] - origin[1]!, pb[2] - origin[2]!], m.widthM, m.depthM);
        pos.push(...prism);
        const c = m.colour ?? b.colour;
        for (let i = 0; i < prism.length / 3; i++) colours.push(...c);
        members++;
      }
    }
    if (!members) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos.map((v) => v * 1000), 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
    g.computeVertexNormals();
    // Painted steel: a satin paint, no metal showing; at night it has what the lamps and the floodlights send it (./nightFixtures).
    const mesh = new THREE.Mesh(g, (this.steelMat ??= this.night.lit(sunHaze(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0 }), this.haze, this.cloudPass.shadow), true, true)));
    mesh.name = "bridge steel";
    mesh.castShadow = mesh.receiveShadow = true;
    return { mesh, members };
  }

  private wallMat: THREE.MeshStandardMaterial | null = null;
  private wallMaterial(): THREE.MeshStandardMaterial {
    return (this.wallMat ??= this.night.lit(sunHaze(this.night.litWalls(facadeWalls(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 }), this.captures.facades.uniform)), this.haze, this.cloudPass.shadow), true));
  }

  /**
   * A tile's trees: each one a scanned tree model of its crown shape (./treeModels), one instanced mesh a model, as tall
   * as the tree and as wide as `drawnRadius` makes it, turned by its number. A tree's leaves take the orthophoto's mean where it
   * reads as vegetation (as a factor on the model's own leaf colour), else the model's own. The stats count the trees by
   * origin (derived, observed, synthetic), by shape, by model and by colour.
   */
  private async fetchTrees(t: TileCoord): Promise<TreesTile & { buildingsMasked?: boolean; waterMasked?: boolean }> {
    const res = await groundFetch("features", groundDoorPath(TREES_SOURCE, tileKey(t)), undefined, FEATURE_LET_GO_MS);
    if (!res.ok) throw new Error(`trees ${tileKey(t)}: HTTP ${res.status}`);
    return (await res.json()) as TreesTile & { buildingsMasked?: boolean; waterMasked?: boolean };
  }

  private async treeTile(t: TileCoord, tile: TreesTile & { buildingsMasked?: boolean; waterMasked?: boolean }): Promise<FeatureTile> {
    await Promise.race([this.captures.ready, sleep(15_000)]);
    tile.trees = tile.trees.filter(([lat, lon]) => !this.captures.covers(lat, lon, "trees"));
    const over = await this.photoOver(t);
    const photo = over ? photoPixels(over) : null;
    const n = tile.trees.length;
    const group = new THREE.Group();
    group.name = `trees ${tileKey(t)}`;
    const dropped = Object.fromEntries(Object.entries(tile.dropped ?? {}).map(([why, k]) => [`notTrees ${why}`, k]));
    if (!n) return { state: "ready", group, stats: { trees: 0, ...dropped }, provenance: tile.provenance, mapped: tile.mapped?.provenance ?? null, usedAt: 0 };
    const centre = geodeticToEnu(tileCentre(t), this.geo.origin);
    group.position.set(centre[0] * 1000, centre[1] * 1000, centre[2] * 1000);
    const counts: Record<string, number> = { trees: n, [`trees ${tile.treeSource ?? "none"}`]: n, coloured: 0, colourStand: 0, colourModel: 0 };
    const add = (k: string) => void (counts[k] = (counts[k] ?? 0) + 1);
    await this.treeModels.ready;
    const models = this.treeModels.models;
    if (!models.length) counts.notDrawn = n;
    const byModel = new Map<TreeModel, Array<{ tree: (typeof tile.trees)[number]; scale: [number, number, number]; n: number }>>();
    let i = 0;
    for (const [shape, list] of models.length ? treesByShape(tile.trees) : []) {
      for (const { tree, draw } of list) {
        // The tree's number: its place in the tile, and the tile's, so a wood is not one model in one turn.
        const k = i++ + t.x * 7919 + t.y * 104729;
        const model = modelFor(models, shape, k)!;
        const on = byModel.get(model) ?? [];
        on.push({ tree, scale: draw.crownScale, n: k });
        byModel.set(model, on);
        add(`trees ${draw.origin}`);
        add(`crown ${shape}`);
        add(`model ${model.id}`);
        if (draw.origin === "synthetic") add(`synthetic ${shape}`);
      }
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color(), up = new THREE.Vector3(0, 0, 1);
    for (const [model, list] of byModel) {
      const held = this.treeModels.of(model)!;
      // In an order that is not the ground's, so that a quality step that draws a share of them thins the wood evenly.
      list.sort((a, b) => (Math.imul(a.n + 1, 2654435761) >>> 0) - (Math.imul(b.n + 1, 2654435761) >>> 0));
      const trees = new THREE.InstancedMesh(impostorQuad(), held.material, list.length);
      trees.userData.treeTotal = list.length;
      trees.count = Math.max(1, Math.ceil(list.length * this.quality.step.treeShare));
      trees.name = `trees ${model.id}`;
      trees.customDepthMaterial = held.depth;
      list.forEach(({ tree: [lat, lon], scale: [sx, , sz], n: k }, j) => {
        // Standing on the drawn ground (the same heights the terrain shows), not the LiDAR's own ground datum.
        const ground = this.terrain.heightAt(lat, lon, 15) ?? this.terrain.heightAt(lat, lon) ?? 0;
        const e = geodeticToEnu({ latDeg: lat, lonDeg: lon, heightM: ground }, this.geo.origin);
        p.set((e[0] - centre[0]) * 1000, (e[1] - centre[1]) * 1000, (e[2] - centre[2]) * 1000);
        q.setFromAxisAngle(up, (((Math.imul(k, 2654435761) >>> 0) % 360) * Math.PI) / 180);
        const r = drawnRadius(model, sx, sz);
        trees.setMatrixAt(j, m.compose(p, q, s.set(r * 1000, r * 1000, sz * 1000)));
        // The photo's colour un-developed into albedo as the ground's is, then taken as a factor on the model's leaves.
        // A crown whose own pixels are not vegetation (a made-up shrub's place on sand, a crown the photo is too coarse
        // for) takes the colour of the tile's own vegetation, where the photo shows any: the dune scrub's grey-green
        // beside it, not the model's own leaves, which read yellow on the Presidio's sand (2026-11-24).
        const own = crownColour(photo ? photo.colourAt(t, lat, lon, sx) : null);
        const srgb = own ?? photo?.stand() ?? null;
        if (srgb) c.setRGB(srgb[0], srgb[1], srgb[2], THREE.SRGBColorSpace);
        const albedo: [number, number, number] | null = srgb ? [photoAlbedo(c.r), photoAlbedo(c.g), photoAlbedo(c.b)] : null;
        const tint = leafTint(albedo, model);
        trees.setColorAt(j, c.setRGB(tint[0], tint[1], tint[2], THREE.LinearSRGBColorSpace));
        add(own ? "coloured" : srgb ? "colourStand" : "colourModel");
      });
      if (trees.instanceColor) trees.instanceColor.needsUpdate = true;
      // A tree casts its own outline (the depth material) and reads the sun's shadow once, at its top (./treeImpostors).
      trees.castShadow = true;
      trees.receiveShadow = true;
      trees.instanceMatrix.needsUpdate = true;
      trees.frustumCulled = false;
      group.add(trees);
    }
    return {
      state: "ready",
      group,
      stats: { ...counts, buildingsMasked: tile.buildingsMasked ? 1 : 0, waterMasked: tile.waterMasked ? 1 : 0, ...dropped },
      provenance: tile.provenance,
      mapped: tile.mapped?.provenance ?? null,
      usedAt: 0,
    };
  }

  /**
   * The buildings drawn over a box (degrees), each with the seat it stands on, and the state of every buildings tile
   * that covers the box: `ready` (drawn), `failed` (none drawn: none to collide with), else `loading` or `absent`. The
   * tiles are asked for (nearest the box first, kept while asked), whatever the camera looks at: a walker's ground
   * (./matrixGround) must have the buildings round the walker, not round the point the camera aims at.
   */
  buildingsIn(south: number, west: number, north: number, east: number, now = performance.now()): { parts: SeatedPart[]; tiles: Array<{ key: string; state: BuildingsTileState }> } {
    const a = tileForGeodetic({ latDeg: north, lonDeg: west, heightM: 0 }, BUILDINGS_ZOOM);
    const b = tileForGeodetic({ latDeg: south, lonDeg: east, heightM: 0 }, BUILDINGS_ZOOM);
    const parts: SeatedPart[] = [];
    const tiles: Array<{ key: string; state: BuildingsTileState }> = [];
    let fresh = false;
    for (let x = a.x; x <= b.x; x++)
      for (let y = a.y; y <= b.y; y++) {
        const t = { z: BUILDINGS_ZOOM, x, y }, key = tileKey(t), held = this.buildings.get(key);
        if (!this.asked.has(key)) fresh = true;
        this.asked.set(key, { t, at: now });
        // A tile whose file has come and whose meshes are still being built stands as its footprints (`footprints`).
        const state = !held ? "absent" : held.state === "ready" || held.state === "failed" ? held.state : this.footprintsOf(held) ? "footprints" : "loading";
        tiles.push({ key, state });
        const shown = !this.hiddenLayers.has("buildings");
        if (shown && held?.state === "ready" && held.parts) parts.push(...held.parts);
        else if (shown && state === "footprints") parts.push(...held!.footprints!);
      }
    // A tile newly asked is asked now, not at the next selection (up to `SELECT_EVERY_MS` later).
    if (fresh) this.lastSelect = -Infinity;
    return { parts, tiles };
  }

  /** When and how each buildings tile asked by a walker's ground came (the page's clock, ms): a journey's timeline. */
  askedTimes(): Array<{ key: string; state: BuildingsTileState; askedAt?: number; fileAt?: number; readyAt?: number }> {
    return [...this.asked.keys()].map((key) => {
      const held = this.buildings.get(key);
      const state: BuildingsTileState = !held ? "absent" : held.state === "ready" || held.state === "failed" ? held.state : held.footprints ? "footprints" : "loading";
      return { key, state, askedAt: held?.askedAt, fileAt: held?.fileAt, readyAt: held?.readyAt };
    });
  }
  /** Buildings tiles a walker's ground asked for, and when: selected before the camera's own for `ASKED_MS` after. */
  private readonly asked = new Map<string, { t: TileCoord; at: number }>();

  stats(): { layers: GroundLayerStats[]; captures: Record<string, unknown>; sun: Record<string, unknown>; around: { latDeg: number; lonDeg: number } | null; sky: { framesDrawn: number; framesWithout: number; lastWithout: Record<string, unknown> | null } } {
    const sum = (map: Map<string, FeatureTile>) => {
      const counts: Record<string, number> = {};
      for (const t of map.values()) for (const [k, v] of Object.entries(t.stats ?? {})) counts[k] = (counts[k] ?? 0) + v;
      const tiles = { ready: 0, loading: 0, failed: 0 };
      for (const t of map.values()) tiles[t.state === "ready" ? "ready" : t.state === "failed" ? "failed" : "loading"]++;
      // When the first and the last of the tiles held now were drawn (the page's clock, ms).
      const at = [...map.values()].map((t) => t.readyAt).filter((v): v is number => v !== undefined);
      return { counts, tiles: { ...tiles, ...(at.length ? { firstReadyMs: Math.min(...at), lastReadyMs: Math.max(...at) } : {}) } };
    };
    const b = sum(this.buildings), tr = sum(this.trees);
    const terrain = this.terrain.stats();
    // The trees of a tile are from one source (the LiDAR, the canopy height model, or the land cover); the layer lists each
    // source drawn with its kind, licence and credit, and how many tiles carry it.
    const treeSources = new Map<string, BuildingCredit & { kind: GroundProvenance["kind"]; method?: string }>();
    for (const t of this.trees.values())
      for (const p of [t.provenance, t.mapped]) {
        if (!p) continue;
        const had = treeSources.get(p.source);
        treeSources.set(p.source, { dataset: p.source, licence: p.licence, credit: p.attribution, parts: (had?.parts ?? 0) + 1, kind: p.kind, method: p.method });
      }
    const treeCredits = [...treeSources.values()].sort((a, b) => b.parts - a.parts);
    const treeKinds = new Set(treeCredits.map((c) => c.kind));
    // Every credit the drawn buildings ask for, summed over the tiles: the ODbL notice, each footprint dataset, the LiDAR.
    const credits = new Map<string, BuildingCredit>();
    for (const t of this.buildings.values())
      for (const c of t.credits ?? []) {
        const had = credits.get(c.credit);
        credits.set(c.credit, { ...c, parts: (had?.parts ?? 0) + c.parts });
      }
    const buildingCredits = [...credits.values()].sort((a, b) => Number(b.dataset === "database") - Number(a.dataset === "database") || b.parts - a.parts);
    return {
      layers: [
        {
          layer: "imagery",
          kind: "observed",
          source: terrain.imagery.source,
          licence: [...new Set(terrain.imagery.by.map((r) => r.licence))].join("; "),
          attribution: terrain.imagery.attribution,
          tiles: { ready: terrain.imagery.draped, loading: terrain.imagery.pending, failed: terrain.imagery.failed },
          counts: Object.fromEntries(terrain.imagery.by.map((r) => [`${r.source}${r.date ? ` ${r.date}` : ""}${r.published ? ` published ${r.published}` : ""}`, r.tiles])),
          // Each tile's own date, from its source's catalog or vintage: one line says when, and whether the view mixes them.
          dates: terrain.imagery.dates,
          note: terrain.imagery.dates.note,
        },
        { layer: "elevation", kind: "observed", source: "AWS Terrain Tiles (z10–15), USGS 3DEP (z16–17)", licence: "public-domain + open data", attribution: terrain.attribution, tiles: { ready: terrain.loaded, loading: terrain.loading, failed: terrain.failed }, counts: terrain.elevation },
        {
          layer: "water",
          kind: "mixed",
          source: `${OSM_FEATURES_SOURCE.name}; USGS 3DEP shoreline; ${terrain.water.level}`,
          licence: OSM_FEATURES_SOURCE.licence,
          attribution: OSM_FEATURES_SOURCE.attribution,
          tiles: { ready: terrain.water.tiles, loading: terrain.water.pending, failed: terrain.water.failed },
          counts: { share: terrain.water.share, levelM: terrain.water.levelM, windMps: terrain.water.windMps, roughness: terrain.water.roughness },
          note: `mask observed (${terrain.water.mask}); surface at mean sea level (observed datum); colour from the orthophoto's water (observed, glint left out), toward bay mud over the shallows by the terrain tiles' sea floor (observed) at an assumed Kd 1.5/m; waves synthetic (${terrain.water.waves})`,
        },
        {
          layer: "buildings",
          kind: "mixed",
          source: b.counts.filled ? BUILDINGS_SOURCE.name : OSM_BUILDINGS_SOURCE.name,
          licence: BUILDINGS_SOURCE.licence,
          attribution: buildingCredits.length ? buildingCredits.map((c) => c.credit).join("; ") : BUILDINGS_SOURCE.attribution,
          tiles: { ...b.tiles, inView: this.buildingsInView },
          counts: b.counts,
          credits: buildingCredits,
          note:
            "footprints observed (OSM's, else Overture's of another dataset, each credited); each height observed (height tag, or measured from the LiDAR's returns), derived (levels × 3 m, or a dataset's estimate) or synthetic (a default by type); a roof tagged (observed), fitted to the LiDAR (derived) or flat by default (synthetic); each wall's façade by geo-core facade-style.ts (its albedo observed from building:colour or building:material, else synthetic, one of Hong Kong's façade families by use, height and age, counted as `family <name>`; its storeys derived from building:levels, else synthetic; its windows a curtain wall where building:material is glass, else synthetic by use and height), counted as `facade <kind>`, `wall <kind>` and `storeys <kind>`; a wall of no tag weathered (streaks by its family, age and height, tone by storey, a home's balconies and air-conditioners, a curtain wall's panes out of plane), synthetic, counted as `wear synthetic`; a podium of a family of its own at the foot of most untagged towers that stand on the ground, synthetic, counted as `podium synthetic`; shopfronts with sign bands on a podium's ground storeys (a part tagged shop, observed; a part a tower part stands on, derived; the made-up podium, synthetic; the proportions and sign colours by eye), counted as `shopfront <kind>`; the parts of one building on one ground, its lowest; a plant room on a tall flat roof whose top was not measured, synthetic, counted as `roofPlant synthetic`; a parapet 1.1 m high on a flat roof 8 m or higher whose top was not measured, synthetic, counted as `parapet synthetic`; `filled` counts the tiles the platform filled, the rest are OSM's alone",
        },
        {
          layer: "trees",
          kind: treeKinds.size > 1 ? "mixed" : (treeCredits[0]?.kind ?? "derived"),
          source: treeCredits.length ? treeCredits.map((c) => c.dataset).join("; ") : TREES_SOURCE.name,
          licence: treeCredits.length ? [...new Set(treeCredits.map((c) => c.licence))].join("; ") : TREES_SOURCE.licence,
          attribution: treeCredits.length ? [...new Set(treeCredits.map((c) => c.credit))].join("; ") : TREES_SOURCE.attribution,
          tiles: tr.tiles,
          counts: tr.counts,
          credits: treeCredits,
          note: `${treeCredits.map((c) => `${c.dataset} (${c.kind}${c.method ? `: ${c.method}` : ""})`).join("; ") || "no tile drawn yet"}; each tree's origin counted (\`trees derived|observed|synthetic\`: OSM's single trees observed, its rows' and scrub's trees synthetic, \`synthetic <shape>\` by shape); crown shape from OSM's tags, else round (synthetic); each tree drawn as a scanned model of its shape (\`model <id>\`: ${this.treeModels.problem ? `none drawn: ${this.treeModels.problem}` : this.treeModels.models.map((m) => `${m.id}, ${m.source.name} ${m.source.asset} by ${m.source.authors.join(" and ")}, ${m.source.licence}`).join("; ") || "loading"}), sized by the tree's height and crown radius; its leaves tinted by the orthophoto's colour where that reads as vegetation (observed, \`coloured\`), else the model's own (\`colourModel\`)`,
        },
      ],
      captures: this.captures.stats(),
      sun: { ...this.sunStats, cityLight: this.cityLightStats() },
      around: this.around,
      sky: { framesDrawn: this.skyFrames, framesWithout: this.skyMissed, lastWithout: this.skyMissedState },
    };
  }

  /** What the city's light is drawn with (./cityLight): the sun's cascades, the walls' sky and feet, the panes, the haze's lobe. */
  private cityLightStats(): Record<string, unknown> {
    return {
      parts: { ...this.parts },
      shadow: {
        mapSize: this.shadowMapSize,
        reachM: SHADOW_REACH_M,
        cascades: this.suns.map((_, k) => {
          const b = this.shadowBoxes[k];
          return {
            fromM: k === 0 ? 0 : Math.round(this.splits[k]!),
            toM: Math.round(this.splits[k + 1]!),
            boxKm: b ? [Math.round(b.w / 1e4) / 100, Math.round(b.h / 1e4) / 100] : null,
            texelM: b ? Math.round((b.w / this.shadowMapSize / 1000) * 100) / 100 : null,
          };
        }),
        draws: this.shadowDraws,
        rule: `${this.suns.length} cascade(s) of ${this.shadowMapSize} px to ${SHADOW_REACH_M / 1000} km, split by a log/linear blend${CASCADED ? "" : " (one map: three's lights chunk is not the one the cascades were written against)"}; each box fitted to its slice in the light's frame, its side one of ${SHADOW_SIDES_PER_OCTAVE} sizes an octave and its centre on a whole texel; drawn again when a box, the light or the tiles change, at most every ${SHADOW_EVERY_MS} ms; a fragment takes the finest map that holds it`,
      },
      foot: this.footTarget
        ? {
            mapSize: this.footSize,
            texelM: FOOT_TEXEL_M,
            box: this.footCentre ? this.footUniforms.footBox.value.toArray().map((v) => Math.round(v)) : null,
            tiles: this.footMeshes.size,
            atLookPoint: this.lookAt ? this.footAt(this.lookAt[0], this.lookAt[1]) : null,
            draws: this.footDraws,
            rule: `each wall standing on the ground adds its view factor from the ground (Lambert's, analytic) out to 2.5 times its height (at most ${FOOT_REACH_M} m); the ground's sky light times 1 − F·(1 − ${this.parts.cityK}); the sun's direct light is the shadow's`,
          }
        : "none on this tier",
      occlusion: `each wall's sky from ${SKY_RAY_DEG.length} level rays to ${SKY_REACH_M} m when its tile loads, and again for every tile that loads or is let go within that reach (queued, a fixed budget of walls a frame: a wall's sky does not depend on the order its tiles arrived in), the street's view factors per ray; what a blocked ray meets at ${this.parts.cityK} of the sky probe's radiance, a reflection run down past every neighbour at ${this.parts.groundK} (docs/research/matrix-photoreal.md § the walls' sky)`,
      panes: "a coated pane's tint is its F0 over 0.04 (geo-core FAMILIES), the room behind it the diffuse",
      hazeLobe: this.hazeLobeStats,
    };
  }

  /** Point the sky's pixels with the camera that draws it now (the view's, or a face of the environment's probe). */
  private aimSky(camera: THREE.Camera): void {
    skyFromClip(camera, this.skyMaterial.uniforms.skyFromClip!.value as THREE.Matrix4);
    this.skyMaterial.uniformsNeedUpdate = true;
  }

  /**
   * After the view drew a frame into the canvas: whether three drew the sky in it (a frame without it would show the
   * last frame's sky, or the canvas's clear colour on the first). Counted, with what the sky and the camera were, in
   * `data-ground` `sky`; the ride journey asserts none.
   */
  afterFrame(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    if (renderer.getRenderTarget() !== null) return;
    if (this.skyDrawnAt === renderer.info.render.frame) {
      this.skyFrames++;
      return;
    }
    this.skyMissed++;
    const finite = (m: THREE.Matrix4) => m.elements.every(Number.isFinite);
    this.skyMissedState = {
      atMs: Math.round(performance.now()),
      frame: renderer.info.render.frame,
      visible: this.sky.visible,
      inGroup: this.sky.parent === this.group,
      groupInScene: !!this.group.parent,
      groupVisible: this.group.visible,
      layers: [this.sky.layers.mask, camera.layers.mask],
      materialVisible: this.skyMaterial.visible,
      cameraFinite: finite(camera.matrixWorld) && finite(camera.projectionMatrix),
      cameraIsView: camera.type,
    };
  }

  /**
   * The parts of a buildings file that stand as solids: a fitted roof steeper than a roof (a stored tile from before the
   * bound: a crown read as one) is not drawn, and a low home whose roof nothing gives takes its region's (geo-core
   * `standingRoof`, `defaultRoof`): not a flat box; a tower's envelope round its mapped members is not a solid, and its
   * members have no rooms (geo-core `structures`); nor is a mapped part that a bridge's model stands in for (geo-core
   * bridge-models.ts `replaces`).
   */
  private standingParts(all: readonly BuildingPart[]): { parts: BuildingPart[]; structure: ReturnType<typeof structures> } {
    const parts = all.map((p) => defaultRoof(standingRoof(p)));
    const structure = structures(parts);
    for (let i = parts.length - 1; i >= 0; i--) if (structure.envelopes.has(parts[i]!.id) || this.bridgeReplaces.has(parts[i]!.id)) parts.splice(i, 1);
    return { parts, structure };
  }

  /**
   * A tile's solids from its file seated on the ground held now (the rule the drawn ones use, geo-core `seatParts`): what
   * a walker collides with until the tile's meshes are built, once some ground under them is held (a view opened a
   * moment ago holds none yet). A part a capture shows is kept: it stands there all the same.
   */
  private footprintsOf(tile: FeatureTile): SeatedPart[] | undefined {
    if (tile.footprints || !tile.file) return tile.footprints;
    const parts = tile.file;
    const { seated } = seatParts(parts, parts.map((p) => groundUnder(this.terrain, p)));
    if (parts.length && seated.every((s) => !s)) return undefined;
    tile.file = undefined;
    return (tile.footprints = seated.filter((s): s is SeatedPart => !!s));
  }

  /** The terrain's photo over a tile, waited for a while (the terrain asks the photos of the tiles it draws). */
  private async photoOver(t: TileCoord, waitMs = PHOTO_WAIT_MS): Promise<ReturnType<TerrainLayer["photoOver"]>> {
    for (let waited = 0; ; waited += 500) {
      const over = this.terrain.photoOver(t);
      if (over || waited >= waitMs || this.disposed) return over;
      await sleep(500);
    }
  }

  /** Where buildings and trees were last chosen round (the point looked at: a ride keeps it on the ridden thing). */
  private around: { latDeg: number; lonDeg: number } | null = null;
  /** The building tiles in the view at the last selection: how many are wanted, drawn and failed. */
  private buildingsInView = { tiles: 0, ready: 0, failed: 0 };

  dispose(): void {
    this.disposed = true;
    for (const map of [this.buildings, this.trees]) for (const t of map.values()) disposeGroup(t.group);
    this.buildings.clear();
    this.trees.clear();
    this.captures.dispose();
    this.night.dispose();
    this.cloudPass.dispose();
    this.sunDisc.dispose();
    this.nightMeterTarget.dispose();
    this.renderer.setPixelRatio(this.basePixelRatio);
    this.terrain.emission = null;
    this.terrain.setSink([]);
    this.sky.geometry.dispose();
    this.skyMaterial.dispose();
    this.skyTexture.dispose();
    for (const sun of this.suns) sun.dispose();
    for (const m of this.footMeshes.values()) m.geometry.dispose();
    this.footMeshes.clear();
    this.footMaterial.dispose();
    this.footTarget?.dispose();
    this.envTarget?.dispose();
    this.meterTarget.dispose();
    this.pmrem.dispose();
    this.wallMat?.dispose();
    this.steelMat?.dispose();
    this.treeModels.dispose();
    this.group.clear();
    this.scene.fog = this.saved.fog;
    this.scene.environment = this.saved.environment;
    this.renderer.toneMappingExposure = this.saved.exposure;
    this.renderer.shadowMap.enabled = this.saved.shadows;
    this.renderer.toneMapping = this.saved.toneMapping;
    this.renderer.autoClearColor = this.saved.clearColour;
    delete this.host.dataset.ground;
  }
}

/** The ground a building stands on: the lowest terrain under its outline (m), or undefined before fine terrain loads. */
function groundUnder(terrain: TerrainLayer, p: BuildingPart): number | undefined {
  // The zoom-15 ground where it is held, else the finest held: a tile 9 km ahead has no zoom-15 ground for minutes,
  // and its buildings were dropped (6,762 of the harbour's, 2026-11-07).
  return lowestGround(p.outline, (lat, lon) => terrain.heightAt(lat, lon, 15) ?? terrain.heightAt(lat, lon));
}

/** A building's id as a number in [0, 1): the same building always draws the same. */
function idNumber(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** A tile's centre's distance from a place (m, on the sphere's tangent: tiles within a few km). */
function distanceM(t: TileCoord, p: { latDeg: number; lonDeg: number }): number {
  const c = tileCentre(t);
  return Math.hypot((c.latDeg - p.latDeg) * 111_195, (c.lonDeg - p.lonDeg) * 111_195 * Math.cos((p.latDeg * Math.PI) / 180));
}

/** Two lists of tiles with a distance each, as one, nearest first, each tile once. */
function mergeNearest(...lists: ReadonlyArray<readonly (readonly [TileCoord, number])[]>): TileCoord[] {
  const best = new Map<string, readonly [TileCoord, number]>();
  for (const list of lists) for (const e of list) if (!best.has(tileKey(e[0])) || best.get(tileKey(e[0]))![1] > e[1]) best.set(tileKey(e[0]), e);
  return [...best.values()].sort((a, b) => a[1] - b[1]).map((e) => e[0]);
}

/** Whether a tile's centre is in front of the camera, within its horizontal field of view and 15° more. */
function inView(camera: THREE.PerspectiveCamera): (t: TileCoord, geo: GeoReference) => boolean {
  const f = new THREE.Vector3();
  camera.getWorldDirection(f);
  const heading = Math.atan2(f.x, f.y);
  const half = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * Math.max(1, camera.aspect)) + (15 * Math.PI) / 180;
  const looksDown = Math.hypot(f.x, f.y) < 0.2;
  return (t, geo) => {
    if (looksDown) return true;
    const c = geodeticToEnu(tileCentre(t), geo.origin);
    const dx = c[0] - camera.position.x / 1000, dy = c[1] - camera.position.y / 1000;
    if (Math.hypot(dx, dy) < 400) return true;
    const off = Math.abs(((Math.atan2(dx, dy) - heading + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
    return off <= half;
  };
}

/** The tiles of zoom `z` within `rangeM` of a place, nearest first. */
function tilesAround(latDeg: number, lonDeg: number, z: number, rangeM: number): TileCoord[] {
  const box = bboxAround({ lat: latDeg, lon: lonDeg }, rangeM);
  const a = tileForGeodetic({ latDeg: box.north, lonDeg: box.west, heightM: 0 }, z);
  const b = tileForGeodetic({ latDeg: box.south, lonDeg: box.east, heightM: 0 }, z);
  const here = tileForGeodetic({ latDeg, lonDeg, heightM: 0 }, z);
  const out: TileCoord[] = [];
  for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++) out.push({ z, x, y });
  return out.sort((p, q) => Math.hypot(p.x - here.x, p.y - here.y) - Math.hypot(q.x - here.x, q.y - here.y));
}

/**
 * A tile's cut of the terrain's photo (TerrainLayer `photoOver`) as pixels: the sRGB mean (0–1) of the photo inside a
 * crown, or null for a crown off the picture.
 */
/** The least share of a tile's photo that reads as vegetation for its mean to stand for the tile's plants. */
const STAND_MIN_SHARE = 0.02;

function photoPixels(over: { image: ImageBitmap; offset: [number, number]; scale: number }): { colourAt(t: TileCoord, lat: number, lon: number, radiusM: number): [number, number, number] | null; stand(): [number, number, number] | null } {
  const { image, offset, scale } = over;
  const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale));
  const g = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
  g.drawImage(image, offset[0] * image.width, offset[1] * image.height, image.width * scale, image.height * scale, 0, 0, width, height);
  const { data } = g.getImageData(0, 0, width, height);
  let stand: [number, number, number] | null | undefined;
  return {
    colourAt(t, lat, lon, radiusM) {
      const [u, v] = tileUv(t, lat, lon);
      const mPerPx = (40_075_016 * Math.cos((lat * Math.PI) / 180)) / 2 ** t.z / width;
      const r = Math.max(1, Math.round((radiusM * 0.6) / mPerPx));
      // The photo's rows run from the south (it is decoded so); `v` runs from the north.
      const cx = Math.round(u * width), cy = Math.round((1 - v) * height);
      let R = 0, G = 0, B = 0, k = 0;
      for (let y = cy - r; y <= cy + r; y++)
        for (let x = cx - r; x <= cx + r; x++) {
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          const o = (y * width + x) * 4;
          R += data[o]!, G += data[o + 1]!, B += data[o + 2]!, k++;
        }
      return k ? [R / k / 255, G / k / 255, B / k / 255] : null;
    },
    /**
     * The tile's own vegetation: the mean of the pixels that read as vegetation (./treeShapes `vegetationLike`), where
     * they are at least `STAND_MIN_SHARE` of the tile; else null. Read once.
     */
    stand() {
      if (stand !== undefined) return stand;
      let R = 0, G = 0, B = 0, k = 0;
      for (let o = 0; o < data.length; o += 4) {
        if (!vegetationLike([data[o]! / 255, data[o + 1]! / 255, data[o + 2]! / 255])) continue;
        R += data[o]!, G += data[o + 1]!, B += data[o + 2]!, k++;
      }
      return (stand = k >= STAND_MIN_SHARE * (data.length / 4) ? [R / k / 255, G / k / 255, B / k / 255] : null);
    },
  };
}

function disposeGroup(g: THREE.Group | undefined): void {
  g?.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else if (mat && (mat as THREE.MeshStandardMaterial).map) {
      // A roof's map is the terrain's photo, which the ground's tiles wear too: the terrain disposes it.
      if (!mat.userData.sharedMap) (mat as THREE.MeshStandardMaterial).map?.dispose();
      mat.dispose();
    }
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
