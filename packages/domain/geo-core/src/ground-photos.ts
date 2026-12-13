// WHICH PHOTO A GROUND TILE WEARS (docs/worlds-and-runs.md § the Matrix's photoreal ground, "the photo a tile wears").
//
// A drawn tile does not always wear the photo of its own extent. It wears the photo whose pixels are about one screen
// pixel each, no finer than its source's own pixels, and, until that one has come, the finest photo of an ancestor
// already held, cut to the tile's extent. So:
//   - a far tile asks for its parent's or grandparent's photo, which shows the same detail on screen for a quarter or a
//     sixteenth of the requests (the selection leaves most tiles at 115 to 230 px on screen, and a photo is 512 px);
//   - a tile of EOX's 10 m mosaic finer than zoom 13 asks for the zoom-13 photo, the same pixels a finer request enlarges;
//   - a tile is never bare mesh while any ancestor's photo is held.
//
// Pure: no DOM, no network.

import type { Geodetic } from "./geodesy.js";
import { EOX_SOURCE, IMAGERY_PX, imagerySourceForTile, type GroundSource } from "./ground-sources.js";
import { tileRect, type StreamCamera } from "./terrain-stream.js";
import type { TileCoord } from "./terrain.js";

/**
 * The finest zoom at which a source's photo holds more than an enlargement of a coarser one, at `IMAGERY_PX` a side.
 * EOX's mosaic has 10 m pixels: a zoom-13 photo is 7.5 m a pixel at 38° N and 8.9 m at 22° N, so a zoom-14 photo would
 * be the same pixels doubled.
 */
export function photoMaxZoom(source: GroundSource): number {
  return source.id === EOX_SOURCE.id ? 13 : source.maxZoom;
}

/** The tile at zoom `z` that holds `t` (`z` ≤ `t.z`). */
export function ancestorAt(t: TileCoord, z: number): TileCoord {
  const s = t.z - z;
  return s <= 0 ? t : { z, x: t.x >> s, y: t.y >> s };
}

/**
 * The tile's width on screen (px) from a camera whose view is `viewHeightPx` tall: its widest side over its nearest
 * point's distance. `groundM` is the ground's height under it on the camera's datum.
 */
export function tileScreenPx(t: TileCoord, cam: StreamCamera, viewHeightPx: number, origin: Geodetic, groundM = 0): number {
  const r = tileRect(t, origin, groundM);
  const dx = Math.max(r.minX - cam.position[0], 0, cam.position[0] - r.maxX);
  const dy = Math.max(r.minY - cam.position[1], 0, cam.position[1] - r.maxY);
  const d = Math.max(1, Math.hypot(dx, dy, cam.position[2] - r.z));
  const width = Math.max(r.maxX - r.minX, r.maxY - r.minY);
  return (width / d) * (viewHeightPx / (2 * Math.tan(cam.fovRad / 2)));
}

/**
 * The photo tile a drawn tile asks for: the coarsest ancestor (or itself) whose photo still has a pixel per screen pixel
 * or more, no finer than its source's own pixels (`photoMaxZoom`), and not coarser than the source's first zoom.
 */
export function photoTileFor(t: TileCoord, screenPx: number): TileCoord {
  // A source of 256 px tiles (GSI's) needs one zoom finer than a 512 px one for the same pixels on screen.
  const px = imagerySourceForTile(t).tilePx ?? IMAGERY_PX;
  const coarser = screenPx >= px ? 0 : Math.floor(Math.log2(px / Math.max(1, screenPx)));
  let z = Math.max(0, t.z - coarser);
  // The source is its place's at that zoom; capping may move to a zoom whose source differs (NAIP starts at 11), so the
  // cap is read once more there.
  for (let i = 0; i < 2; i++) {
    const source = imagerySourceForTile(ancestorAt(t, z));
    z = Math.min(z, photoMaxZoom(source));
  }
  return ancestorAt(t, z);
}

/**
 * Where tile `t` lies in the photo of `photo` (an ancestor or itself), as a texture's transform: uv' = uv · scale +
 * offset, with uv's v from the south (the photo is decoded with its rows from the south).
 */
export function photoUv(t: TileCoord, photo: TileCoord): { offset: [number, number]; scale: number } {
  const k = t.z - photo.z;
  if (k < 0) throw new Error(`photo ${photo.z}/${photo.x}/${photo.y} is finer than tile ${t.z}/${t.x}/${t.y}`);
  const n = 2 ** k;
  const dx = t.x - photo.x * n, dy = t.y - photo.y * n;
  if (dx < 0 || dy < 0 || dx >= n || dy >= n) throw new Error(`photo ${photo.z}/${photo.x}/${photo.y} does not hold tile ${t.z}/${t.x}/${t.y}`);
  const scale = 1 / n;
  return { offset: [dx * scale, 1 - (dy + 1) * scale], scale };
}
