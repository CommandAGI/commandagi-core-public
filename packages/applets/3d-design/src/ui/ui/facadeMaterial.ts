/**
 * A building's walls with their storeys and windows (geo-core facade-style.ts says which, per building, from its tags):
 * each wall takes the whole number of bays nearest its length over the style's bay, and a row of windows a storey,
 * counted from the wall's foot. Glass is dark (the room behind it) and smooth, so the sky's environment map mirrors in
 * it by Fresnel, as in a photograph of a tower: dark where the wall faces the eye, sky-bright where it is seen edge on.
 * A coated pane's tint is its coating's reflectance, so it is the pane's F0 (0.04 + the tint), not a diffuse colour.
 * Where a bay is under about two pixels the wall wears the mean of wall and glass, as the night's windows do.
 *
 * `facadeSkyD` and `facadeSkyH` (./cityLight `wallSky`, at load): per level ray from the wall's middle, the distance to
 * the first building and its top over the wall's foot. They scale the sky and ground light a point gets by what its
 * neighbours hide at its height, and darken a reflection that meets a neighbour or runs down into the city.
 *
 * The attributes, per vertex: `facade` (along the wall from its start, up from its foot, the wall's length (m), and a
 * number of the building's in 0–1), `facadeStyle` (storey height, bay width (m), the glass's share of a bay's width
 * and of a storey's height) and `facadeTint` (the glass's daylight colour, linear: a room behind it, or a curtain wall's
 * coated pane; and the bands: every n bays one bay of the wall is darker by the factor, coded n + factor, 0 none). A
 * vertex without `facadeTint` reads (0, 0, 0, 1): the room's glass and no band. The night layer's lit windows (./nightLayer `litWalls`) read the same grid: `facadeGlass`,
 * `facadeCell`, `facadeShare`, `facadeBlur`, `facadeWidth` (a pixel's size in bays and storeys), set here before the emissive chunk.
 *
 * `facadeWear` (geo-core `FacadeWear`, made up and 0 on a tagged wall): streaks, storey tone, balconies, panes. From 1.5
 * to 4 km a storey is under two pixels, so each is drawn as tone and as the normal's tilt, not geometry, and each fades
 * to its own mean where its detail is under a pixel (no texture to take mipmaps of): the streaks' columns, a storey's
 * own tone and a balcony's band. What is larger than a storey stays: a run of streaks 9 m long, the blotches of
 * weathering (about 15 m), a group of storeys' tone, a block of panes. A balcony's slab faces down, so its share of the
 * wall tilts the normal down and the sun's height sets its shade; a block of panes tilts a little, so the sky's
 * reflection breaks up across a curtain wall.
 *
 * `facadeTop` (the wall's top over its foot, a parapet's included) and `facadePodium` (geo-core `FacadeStyle.podium`:
 * its top over the foot, then its albedo; 0 none) are what reads at 1.5 to 4 km where the storeys have faded: run-off
 * columns from the roof's edge, wider than two pixels there, and a podium's darker base.
 *
 * `facadeShop` (geo-core `Shopfront`: the band's top over the foot, a shop storey's height, a shop's frontage and the
 * mullions' spacing, m; 0 none) draws a podium's ground storeys as shopfronts: in each shop storey glass between
 * mullions and piers, a darker soffit, then a sign band, one sign a shop in a colour of geo-core `SIGNS`, drawn by a
 * hash of the shop. Under about two pixels a shop storey, the band wears its mean.
 *
 * `facadePhoto` (u, v in the photo atlas, and 1 on a photo wall; ./facadePhotos) lays a building's photo façade over
 * its family. A vertex without it reads (0, 0, 0, 1): no photo.
 */
import * as THREE from "three";
import { GLASS_INTERIOR, SHOPFRONT, SIGNS, WELL_FROM_M } from "@commandagi/geo-core/facade-style";
import { CITY_K, SKY_RAY_DEG } from "./cityLight";

const glslVec3 = (c: readonly number[]) => `vec3(${c.map((v) => v.toFixed(4)).join(", ")})`;
const SIGN_TOTAL = SIGNS.colours.reduce((a, [, w]) => a + w, 0);
/** A sign's colour from a number in [0, 1), by the colours' weights (geo-core `SIGNS`). */
const SIGN_GLSL = (() => {
  let acc = 0;
  const lines = SIGNS.colours.map(([, w, c], i) => {
    acc += w;
    return i < SIGNS.colours.length - 1 ? `  if (u < ${(acc / SIGN_TOTAL).toFixed(4)}) return ${glslVec3(c)};` : `  return ${glslVec3(c)};`;
  });
  return `vec3 facadeSignColour(float u) {\n${lines.join("\n")}\n}`;
})();
/** The signs' mean colour by their weights: what a sign band is from far. */
export const SIGN_MEAN = [0, 1, 2].map((k) => SIGNS.colours.reduce((a, [, w, c]) => a + w * c[k]!, 0) / SIGN_TOTAL);

/** Glass's roughness: float glass is optically flat; a little for the panes' bow, which spreads a reflection across a tower. */
const GLASS_ROUGHNESS = 0.08;
/**
 * What a reflection that runs down past every neighbour meets, over the sky probe's ground there: the probe's ground is
 * a plane of albedo 0.2 in full sun (3d-core atmosphere.ts), a city with its shadows is darker and the harbour's water
 * reflects about 0.06 of the light on it: 0.5, by eye (SYNTHETIC).
 */
export const GROUND_REFLECTED_K = 0.5;

/**
 * The parts of the walls' light a view can turn off, to measure what each costs (the Viewport's `__threed.matrix`):
 * the neighbours' occlusion (`facadeSkyD`, `facadeSkyH`) and the coated panes' F0. Shared by every wall material.
 * `facadeCityK` and `facadeGroundK` are `CITY_K` and `GROUND_REFLECTED_K`, uniforms so that one loaded view can be
 * measured at other values (`scripts/workbench/matrix-metric.py` sweeps them); nothing but the measure sets them.
 * `facadeDiffuseK` and `facadeSpecK` scale the walls' sky light and reflection, and `facadeFlat` mixes every wall
 * pixel toward one albedo (`FLAT_ALBEDO`): a measure takes each term out to read its share of the tone (1, 1, 0 drawn).
 */
export const FACADE_LIGHT = { facadeOcclusion: { value: 1 }, facadeCoated: { value: 1 }, facadeCityK: { value: CITY_K }, facadeGroundK: { value: GROUND_REFLECTED_K }, facadeDiffuseK: { value: 1 }, facadeSpecK: { value: 1 }, facadeFlat: { value: 0 } };
/** The one albedo `facadeFlat` mixes toward: about the mean of the families' walls with their windows (a measure's grey). */
const FLAT_ALBEDO = 0.25;

/**
 * `photos` is the atlas of the buildings' photo façades (./facadePhotos `FacadePhotos.uniform`), one texture for every
 * wall of the material; a wall's `facadePhoto` (u, v in it, and 1 where the wall has a photo) lays it over the family.
 */
export function facadeWalls<M extends THREE.MeshStandardMaterial>(m: M, photos: { value: THREE.Texture | null } = { value: null }): M {
  const before = m.onBeforeCompile.bind(m);
  const cacheKey = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => `${cacheKey()}|facade`;
  const g = GLASS_INTERIOR.map((c) => c.toFixed(4)).join(", ");
  m.onBeforeCompile = (shader, renderer) => {
    before(shader, renderer);
    Object.assign(shader.uniforms, FACADE_LIGHT, { facadePhotoMap: photos });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 facade;\nattribute vec4 facadeStyle;\nattribute vec4 facadeTint;\nattribute vec4 facadeWear;\nattribute vec4 facadePodium;\nattribute vec4 facadeShop;\nattribute float facadeTop;\nattribute vec4 facadeSkyD;\nattribute vec4 facadeSkyH;\nattribute vec4 facadePhoto;\nvarying vec4 vFacade;\nvarying vec4 vFacadeStyle;\nvarying vec4 vFacadeTint;\nvarying vec4 vFacadeWear;\nvarying vec4 vFacadePodium;\nvarying vec4 vFacadeShop;\nvarying float vFacadeTop;\nvarying vec4 vFacadeSkyD;\nvarying vec4 vFacadeSkyH;\nvarying vec4 vFacadePhoto;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvFacade = facade;\nvFacadeStyle = facadeStyle;\nvFacadeTint = facadeTint;\nvFacadeWear = facadeWear;\nvFacadePodium = facadePodium;\nvFacadeShop = facadeShop;\nvFacadeTop = facadeTop;\nvFacadeSkyD = facadeSkyD;\nvFacadeSkyH = facadeSkyH;\nvFacadePhoto = facadePhoto;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec4 vFacade;
varying vec4 vFacadeStyle;
varying vec4 vFacadeTint;
varying vec4 vFacadeWear;
varying vec4 vFacadePodium;
varying vec4 vFacadeShop;
varying float vFacadeTop;
varying vec4 vFacadeSkyD;
varying vec4 vFacadeSkyH;
varying vec4 vFacadePhoto;
uniform sampler2D facadePhotoMap;
uniform float facadeOcclusion;
uniform float facadeCoated;
uniform float facadeCityK;
uniform float facadeGroundK;
uniform float facadeDiffuseK;
uniform float facadeSpecK;
uniform float facadeFlat;
float facadeGlass;
float facadeGlassW;
vec3 facadeF0;
float facadeSkyV;
// The tangents of the neighbours' tops over this point, one per ray (0: open), and whether each ray met a building.
vec4 facadeHorizon;
vec4 facadeHit;
float facadeTilt;
vec3 facadeJitter;
float facadeHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
// Value noise: smooth, mean 0.5.
float facadeNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(facadeHash(i), facadeHash(i + vec2(1.0, 0.0)), f.x), mix(facadeHash(i + vec2(0.0, 1.0)), facadeHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float facadeShare;
float facadeBlur;
vec2 facadeWidth;
vec2 facadeCell;
${SIGN_GLSL}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
{
  // Bays fitted to the wall's length, storeys from its foot. Derivatives outside any branch.
  float bays = max(1.0, floor(vFacade.z / max(vFacadeStyle.y, 0.1) + 0.5));
  vec2 cell = vec2(vFacade.x / max(vFacade.z, 1e-3) * bays, vFacade.y / max(vFacadeStyle.x, 0.1));
  vec2 w = fwidth(cell);
  vec2 f = fract(cell);
  vec2 half_ = 0.5 * vFacadeStyle.zw;
  vec2 inside = smoothstep(0.5 - half_ - w, 0.5 - half_ + w, f) * (1.0 - smoothstep(0.5 + half_ - w, 0.5 + half_ + w, f));
  facadeShare = vFacadeStyle.z * vFacadeStyle.w;
  facadeGlass = facadeShare > 0.0 ? inside.x * inside.y : 0.0;
  facadeCell = floor(cell);
  facadeBlur = clamp(max(w.x, w.y) * 2.0 - 0.5, 0.0, 1.0);
  facadeWidth = w;
  // A room behind each window is lighter or darker (blinds, a lamp, its depth): a factor of 0.6 to 2.2 by window.
  float h = fract(sin(dot(facadeCell + vFacade.w * vec2(91.7, 37.3), vec2(12.9898, 78.233))) * 43758.5453);
  vec3 glass = dot(vFacadeTint.rgb, vec3(1.0)) > 0.0 ? vFacadeTint.rgb : vec3(${g});
  // A coated pane (a curtain wall's, or a tagged colour's): its tint is the coating's reflectance over an uncoated
  // pane's 0.04 (geo-core FAMILIES), a mirror's and not a paint's, so it is the specular F0 and the room behind the
  // pane is what the wall's diffuse shows. Drawn as a diffuse tint lit by the sun, it read pale cyan at 3 km.
  float coated = facadeCoated * step(1e-3, distance(glass, vec3(${g})));
  facadeF0 = vec3(0.04) + coated * glass;
  // A coated pane passes less of the room (by eye: about half the visible light).
  glass = mix(glass, vec3(${g}) * 0.6, coated);
  // A band: one bay of every n darker by its factor; under about two pixels a bay, the wall wears the bands' mean.
  float bandN = floor(vFacadeTint.w + 1e-3);
  float bandK = vFacadeTint.w - bandN;
  float banded = bandN >= 2.0 ? 1.0 - step(0.5, mod(facadeCell.x, bandN)) : 0.0;
  float bandMean = bandN >= 2.0 ? (bandN - 1.0 + bandK) / bandN : 1.0;
  vec3 wall = diffuseColor.rgb * mix(mix(1.0, bandK, banded), bandMean, clamp(bandN >= 2.0 ? w.x * 2.0 - 0.5 : 0.0, 0.0, 1.0));
  // A light well (a negative code: its width in hundredths of the face, then its factor): a slot at the middle of a
  // face ${WELL_FROM_M} m or wider, its edges smoothed over a pixel.
  if (vFacadeTint.w < 0.0 && vFacade.z >= ${WELL_FROM_M.toFixed(1)}) {
    float wellCode = -vFacadeTint.w;
    float wellHalf = 0.005 * floor(wellCode + 1e-3);
    float wellK = fract(wellCode);
    float u = abs(vFacade.x / max(vFacade.z, 1e-3) - 0.5);
    float uw = fwidth(u);
    wall *= mix(1.0, wellK, 1.0 - smoothstep(wellHalf - uw, wellHalf + uw, u));
  }
  float seedB = vFacade.w * 97.0;
  float storeyFar = clamp(w.y * 2.0 - 0.5, 0.0, 1.0);
  // Tone by storey (fading to its mean under about two pixels a storey) and by a group of 3 to 8 storeys.
  float groupN = 3.0 + floor(fract(seedB * 7.13) * 6.0);
  float storeyH = facadeHash(vec2(facadeCell.y, seedB));
  float groupH = facadeHash(vec2(floor(facadeCell.y / groupN), seedB + 5.0));
  wall *= 1.0 + vFacadeWear.y * (0.6 * (2.0 * mix(storeyH, 0.5, storeyFar) - 1.0) + (2.0 * groupH - 1.0));
  // Streaks: columns about 1.3 m wide, each in runs of 9 m, darkest under a sill and fading down the storey; the
  // columns' mean where a column is under a pixel. Grime at the foot, and blotches about 15 m across.
  float sx = vFacade.x / 1.3 + seedB;
  float colH = facadeHash(vec2(floor(sx), seedB));
  float run = facadeHash(vec2(floor(sx), floor(vFacade.y / 9.0 + colH * 3.0) + seedB));
  float sill = clamp((0.5 - half_.y - f.y) / max(0.5 - half_.y, 0.05), 0.0, 1.0);
  float streakNear = step(0.55, colH) * step(0.35, run) * mix(0.25, 1.0, 1.0 - sill);
  float streak = mix(streakNear, 0.2, clamp(fwidth(sx) * 2.0 - 0.5, 0.0, 1.0));
  float blotch = facadeNoise(vec2(vFacade.x / 14.0, vFacade.y / 18.0) + seedB) - 0.5;
  wall *= (1.0 - vFacadeWear.x * 0.45 * streak) * (1.0 - vFacadeWear.x * 0.25 * exp(-vFacade.y / 6.0)) * (1.0 + vFacadeWear.x * 0.6 * blotch);
  // Weathering greys a wall: soot and the sun take a paint's or a tile's colour, by its streaks' amount (at 1, a
  // 0.7 of the way to its own grey, 15 % darker). Against the photograph the harbour's pastels read too clean.
  // Run-off from the roof's edge, what stays where the storeys fade: columns 4 to 10 m wide by the building, about
  // half of them stained from the top down over 15 to 70 % of the wall, and the storey or so under the coping darker.
  // A column is two pixels or more at 4 km (a pixel there is about 2.4 m at 60 degrees across 1,920), so it is drawn,
  // not averaged away; its edges are smoothed over a pixel.
  {
    float hasTop = step(1e-3, vFacadeTop);
    float colW = 4.0 + 6.0 * fract(seedB * 3.71);
    float rx = vFacade.x / colW + seedB * 1.3;
    float rh = facadeHash(vec2(floor(rx), seedB + 21.0));
    float rLen = mix(0.15, 0.7, facadeHash(vec2(floor(rx), seedB + 22.0))) * vFacadeTop;
    float below = max(vFacadeTop - vFacade.y, 0.0);
    float re = fwidth(rx);
    float rf = fract(rx);
    float rEdge = smoothstep(0.0, 0.12 + re, rf) * (1.0 - smoothstep(0.88 - re, 1.0, rf));
    float runoff = hasTop * step(0.5, rh) * rEdge * (1.0 - smoothstep(0.3 * rLen, rLen, below));
    float coping = hasTop * (1.0 - smoothstep(1.5, 5.0, below));
    wall *= (1.0 - vFacadeWear.x * 0.4 * runoff) * (1.0 - vFacadeWear.x * 0.25 * coping);
  }
  float wearGrey = dot(wall, vec3(0.2126, 0.7152, 0.0722));
  wall = mix(wall, vec3(wearGrey) * 0.85, min(0.7, 0.7 * vFacadeWear.x));
  // A podium: below its top the wall is the podium's own, darker at its foot (grime), no light well or balcony.
  float podTop = vFacadePodium.x;
  float pw = fwidth(vFacade.y);
  float inPodium = podTop > 0.0 ? 1.0 - smoothstep(podTop - pw, podTop + pw, vFacade.y) : 0.0;
  wall = mix(wall, vFacadePodium.yzw * (1.0 - 0.2 * exp(-vFacade.y / 4.0)), inPodium);
  // A curtain wall's panes in blocks of 4 by 3, each a little out of plane and of tint.
  vec2 block = floor(cell / vec2(4.0, 3.0));
  float blockFar = clamp(max(w.x / 4.0, w.y / 3.0) * 2.0 - 0.5, 0.0, 1.0);
  float pane = vFacadeWear.w * (1.0 - blockFar);
  vec3 bj = vec3(facadeHash(block + seedB), facadeHash(block + seedB + 3.1), facadeHash(block + seedB + 7.7)) - 0.5;
  facadeJitter = bj * 0.08 * pane;
  glass *= 1.0 + 0.3 * bj.x * pane;
  vec3 near = mix(wall, glass * mix(0.6, 2.2, h), facadeGlass);
  vec3 far = mix(wall, glass * 1.4, facadeShare);
  diffuseColor.rgb = mix(near, far, facadeBlur);
  facadeGlassW = mix(facadeGlass, facadeShare, facadeBlur);
  // A podium's shopfronts (geo-core Shopfront): in each shop storey, glass to ${SHOPFRONT.glassTop} of it between mullions
  // and a pier at each shop's edge, a soffit to ${SHOPFRONT.soffitTop} at ${SHOPFRONT.soffitK} of the wall, then the sign band: one
  // sign a shop on ${SIGNS.share} of them (geo-core SIGNS), the wall's own on the rest. The glass is uncoated (F0 0.04).
  // Derivatives outside any branch; the band's mean where a shop storey is under about two pixels.
  float inShop;
  {
    float sy = vFacade.y / max(vFacadeShop.y, 0.1);
    float su = vFacade.x / max(vFacadeShop.z, 0.1);
    float sm = vFacade.x / max(vFacadeShop.w, 0.1);
    float swy = fwidth(sy);
    float suw = fwidth(su);
    float smw = fwidth(sm);
    inShop = vFacadeShop.x > 0.0 ? 1.0 - smoothstep(vFacadeShop.x - pw, vFacadeShop.x + pw, vFacade.y) : 0.0;
    float fy = fract(sy);
    float zGlass = 1.0 - smoothstep(${SHOPFRONT.glassTop.toFixed(3)} - swy, ${SHOPFRONT.glassTop.toFixed(3)} + swy, fy);
    float zSign = smoothstep(${SHOPFRONT.soffitTop.toFixed(3)} - swy, ${SHOPFRONT.soffitTop.toFixed(3)} + swy, fy);
    float zSoffit = clamp(1.0 - zGlass - zSign, 0.0, 1.0);
    vec2 shopId = vec2(floor(su), floor(sy));
    float hasSign = step(facadeHash(shopId + seedB + 31.0), ${SIGNS.share.toFixed(3)});
    vec3 signCol = mix(wall * 0.8, facadeSignColour(facadeHash(shopId * 1.7 + seedB + 47.0)), hasSign);
    float mf = fract(sm);
    float uf = fract(su);
    float frame = max(1.0 - smoothstep(0.04, 0.08 + smw, mf) * (1.0 - smoothstep(0.92 - smw, 0.96, mf)), 1.0 - smoothstep(0.0, 0.05 + suw, uf) * (1.0 - smoothstep(0.95 - suw, 1.0, uf)));
    float shopGlass = zGlass * (1.0 - frame);
    vec3 shopGlassCol = ${glslVec3(SHOPFRONT.glass)} * mix(0.7, 1.5, facadeHash(shopId + seedB + 53.0));
    vec3 shopNear = shopGlass * shopGlassCol + zGlass * frame * vec3(0.12) + zSoffit * wall * ${SHOPFRONT.soffitK.toFixed(3)} + zSign * signCol;
    vec3 shopFar = ${SHOPFRONT.glassTop.toFixed(3)} * (0.8 * ${glslVec3(SHOPFRONT.glass)} * 1.1 + 0.2 * vec3(0.12))
      + ${(SHOPFRONT.soffitTop - SHOPFRONT.glassTop).toFixed(3)} * wall * ${SHOPFRONT.soffitK.toFixed(3)}
      + ${(1 - SHOPFRONT.soffitTop).toFixed(3)} * (${SIGNS.share.toFixed(3)} * ${glslVec3(SIGN_MEAN)} + ${(1 - SIGNS.share).toFixed(3)} * wall * 0.8);
    float shopFarK = clamp(swy * 2.0 - 0.5, 0.0, 1.0);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(shopNear, shopFar, shopFarK), inShop);
    facadeGlass = mix(facadeGlass, shopGlass, inShop);
    facadeGlassW = mix(facadeGlassW, mix(shopGlass, ${(SHOPFRONT.glassTop * 0.8).toFixed(3)}, shopFarK), inShop);
    facadeF0 = mix(facadeF0, vec3(0.04), inShop);
  }
  // The sky this point sees past its neighbours (./cityLight skyShare, the same sums): per ray a 2-D street's view
  // factors, the sky over the neighbour's top at 1 and the rest (its wall, the street) at CITY_K; open rays the field's 1.
  {
    vec4 t = max(vFacadeSkyH - vFacade.y, vec4(0.0)) / max(vFacadeSkyD, vec4(1e-3));
    facadeHit = step(vec4(1e-3), vFacadeSkyD);
    facadeHorizon = t * facadeHit;
    vec4 sky = 0.5 * (1.0 - t * inversesqrt(1.0 + t * t));
    vec4 v = mix(vec4(1.0), sky + facadeCityK * (1.0 - sky), facadeHit);
    vec4 wk = vec4(${SKY_RAY_DEG.map((d) => Math.cos((d * Math.PI) / 180).toFixed(4)).join(", ")});
    facadeSkyV = mix(1.0, dot(v, wk) / dot(wk, vec4(1.0)), facadeOcclusion);
  }
  // Balconies: the lowest share of each storey is a slab's shade with air-conditioners in it (white boxes in about
  // half the bays), in front of wall and window alike; its mean where a storey is under two pixels.
  float b = vFacadeWear.z * (1.0 - inPodium) * (1.0 - inShop);
  float inBand = b > 0.0 ? 1.0 - step(b, f.y) : 0.0;
  float ac = step(0.45, facadeHash(facadeCell + seedB + 11.0)) * step(0.2, f.x) * step(f.x, 0.55);
  float balconyNear = mix(1.0, mix(0.5, 1.15, ac), inBand);
  float balconyMean = 1.0 - b * 0.38;
  diffuseColor.rgb *= mix(balconyNear, balconyMean, storeyFar);
  facadeTilt = 0.6 * mix(inBand, b, storeyFar);
  // A photo façade (./facadePhotos): the atlas's albedo over the family by the photo's alpha, 0 until its JPEG is drawn.
  // The mip levels average a clear edge (0, 0, 0, 0) into the photo, so the sample is read as premultiplied. The photo
  // shows its own windows: the family's glass, its reflection and its tilts are off there, and so are the night's lit windows.
  vec4 photo = texture2D(facadePhotoMap, vFacadePhoto.xy);
  float photoW = vFacadePhoto.z * photo.a;
  diffuseColor.rgb = diffuseColor.rgb * (1.0 - photoW) + vFacadePhoto.z * photo.rgb;
  facadeGlass *= 1.0 - photoW;
  facadeShare *= 1.0 - photoW;
  facadeGlassW *= 1.0 - photoW;
  facadeTilt *= 1.0 - photoW;
  facadeJitter *= 1.0 - photoW;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${FLAT_ALBEDO.toFixed(3)}), facadeFlat);
}`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, ${GLASS_ROUGHNESS.toFixed(3)}, mix(facadeGlass, facadeShare, facadeBlur));`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
// The panes' reflectance where the pixel is glass (a share of it where the bays are under a pixel).
material.specularColorBlended = mix(material.specularColorBlended, facadeF0, facadeGlassW);`,
      )
      .replace(
        "#include <aomap_fragment>",
        `#include <aomap_fragment>
{
  // The sky and ground light past the neighbours, and what the reflection meets: a level ray's neighbour above the
  // reflected direction (its wall, or the street under it) is the city's radiance, CITY_K of the probe's; a reflection
  // that runs down past every neighbour meets the city or the harbour, darker than the probe's ground of albedo 0.2 in
  // full sun (GROUND_REFLECTED_K).
  vec3 up = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
  vec3 n = normalize(nonPerturbedNormal - up * dot(nonPerturbedNormal, up));
  vec3 along = cross(up, n);
  vec3 r = reflect(-geometryViewDir, normal);
  float rUp = dot(r, up);
  float rTan = rUp * inversesqrt(max(1.0 - rUp * rUp, 1e-4));
  // The ray of the reflection's bearing (degrees off the normal toward the wall's run), between the four.
  float phi = clamp(degrees(atan(dot(r, along), max(dot(r, n), 1e-4))), ${SKY_RAY_DEG[0]}.0, ${SKY_RAY_DEG[3]}.0);
  float seg = phi < ${SKY_RAY_DEG[1]}.0 ? 0.0 : phi < ${SKY_RAY_DEG[2]}.0 ? 1.0 : 2.0;
  float lo = seg < 0.5 ? ${SKY_RAY_DEG[0]}.0 : seg < 1.5 ? ${SKY_RAY_DEG[1]}.0 : ${SKY_RAY_DEG[2]}.0;
  float hi = seg < 0.5 ? ${SKY_RAY_DEG[1]}.0 : seg < 1.5 ? ${SKY_RAY_DEG[2]}.0 : ${SKY_RAY_DEG[3]}.0;
  float f = (phi - lo) / (hi - lo);
  vec2 hz = seg < 0.5 ? facadeHorizon.xy : seg < 1.5 ? facadeHorizon.yz : facadeHorizon.zw;
  vec2 hit = seg < 0.5 ? facadeHit.xy : seg < 1.5 ? facadeHit.yz : facadeHit.zw;
  float horizon = mix(hz.x, hz.y, f);
  float met = mix(hit.x, hit.y, f) * (1.0 - smoothstep(horizon - 0.03, horizon + 0.03, rTan));
  float down = (1.0 - met) * smoothstep(0.02, -0.05, rUp);
  float specV = mix(1.0, (1.0 - met * (1.0 - facadeCityK)) * (1.0 - down * (1.0 - facadeGroundK)), facadeOcclusion);
  reflectedLight.indirectDiffuse *= facadeSkyV * facadeDiffuseK;
  reflectedLight.indirectSpecular *= specV * facadeSpecK;
}`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
// The balconies' slabs face down (the scene's up is +z), and a block of panes is a little out of plane.
normal = normalize(normal + normalize((viewMatrix * vec4(0.0, 0.0, -1.0, 0.0)).xyz) * facadeTilt + facadeJitter);`,
      );
  };
  return m;
}
