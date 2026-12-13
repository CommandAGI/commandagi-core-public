// The picture of a geo project (`<name>.geo.tsx`, docs/suggestions.md § previews): the map the studio opens on, with
// the whole globe fitted to the tile. The camera's centre, the projection and the enabled layers are the project's
// saved workspace view (`workspaces/<name>.workspace`) when it has one, else the manifest's own camera with no layers,
// at the timeline's date. The camera's zoom is not used: the globe fills the tile's height (the map: the world's width). It is drawn with the studio's own modules: the projection, the land and its territory
// colouring, the layers resolved from their files (`resolveLayers`) and the marks their renderers emit
// (`globeMarks`), stacked as the Globe stacks them. No words are drawn.
//
// `mapPicture` is the same map of any layers at any camera: the surfaces of a layer and of a saved view
// (packages/appkit/workbench/editors/geo-parts.js) draw their map with it, so a part and its project draw alike.
import type { Picture, PreviewContext, PreviewFile } from "../../../appkit/workbench/picture.js";
import { palette, surface } from "../../../appkit/workbench/picture.js";
import { runCodeDocument } from "@commandagi/document/code/documents";
import { buildProjection, graticulePath, pathFor, type Viewport } from "./projection";
import { loadLand } from "./land";
import { territoryFills } from "./territoryColors";
import { parseGeoFile, type Camera, type WorkspaceData } from "./schemas";
import { parseGeoProject, GEO_PROJECT } from "./newProject";
import { GEO_DOCUMENT } from "./code-files";
import { layerDependencies, resolveLayers, type LayerFileEntry, type LayerOverrides } from "./resolvedLayers";
import { borderPathOf, globeMarks, landFeatures } from "./globeScene";
import { geoTerritoryDisplay, parseGeoDisplay, type GeoDisplayState } from "./ui/lib/studio";

/**
 * The map is laid out as the studio would lay it out in a pane twice the tile's size, then drawn at the tile's
 * size: a marker, a disc and an arc keep their proportion to the globe.
 */
const LAYOUT = 2;
/** The globe's share of the tile's shorter side: a little sky round it, so its rim reads. */
const GLOBE_FILL = 0.94;
/** Rounds of reading: a layer names its dataset or formula, a formula its inputs. */
const ROUNDS = 4;

/** What a map is drawn on: its size, its theme, and `read(path)`, a file of the project by its path from the project's folder. */
export type MapContext = Pick<PreviewContext, "width" | "height" | "theme" | "read">;

/** A reader of the project's files as the resolver holds them: a document in code is run, a record is parsed. */
function projectFiles(read: MapContext["read"], files: Record<string, LayerFileEntry> = {}) {
  const load = async (path: string): Promise<LayerFileEntry> => {
    const f = await read(path);
    const body = f ? new TextDecoder().decode(f.bytes) : null;
    let json = body;
    if (body !== null && GEO_DOCUMENT.test(path)) json = await runCodeDocument(path, body).then((r) => JSON.stringify(r.doc), () => null);
    const parsed = json === null ? null : parseGeoFile(json);
    return (files[path] = parsed?.ok && parsed.file ? { ok: true, file: parsed.file } : { ok: false, error: parsed?.error ?? "File not found" });
  };
  return { files, load };
}

export async function preview(file: PreviewFile, ctx: PreviewContext): Promise<Picture> {
  const text = new TextDecoder().decode(file.bytes);
  const declared = await runCodeDocument(file.path, text);
  const manifest = parseGeoProject(JSON.stringify(declared.doc));
  if (!manifest.ok) return null;

  // The saved view of this project, as the studio restores it (store.ts init).
  const { files, load } = projectFiles(ctx.read);
  const ws = await load(`workspaces/${file.name.replace(GEO_PROJECT, "") || "project"}.workspace`);
  const view = "ok" in ws && ws.ok ? (ws.file.data as WorkspaceData).view : null;
  const studio = ("ok" in ws && ws.ok ? ws.file.metadata?.studio : undefined) as { display?: unknown } | undefined;
  const range = manifest.data.defaultDateRange;
  return mapPicture(
    {
      camera: view?.camera ?? manifest.data.defaultCamera,
      layers: view?.enabledLayers ?? [],
      current: view?.timeline.current ?? range.end,
      overrides: view?.layerOverrides ?? {},
      display: parseGeoDisplay(studio?.display),
      files,
    },
    ctx,
  );
}

/**
 * The map of `layers` (their paths from the project's folder, in draw order) at `camera` and the date `current`.
 * `files`: what is read already, by path (a surface gives the layer it shows as it is now, before it is saved).
 */
export async function mapPicture(
  spec: { camera: Camera; layers: readonly string[]; current: string; overrides?: LayerOverrides; display?: GeoDisplayState | null; files?: Record<string, LayerFileEntry> },
  ctx: MapContext,
): Promise<Picture> {
  const { files, load } = projectFiles(ctx.read, { ...(spec.files ?? {}) });
  const { camera, current, display = null } = spec;
  const paths = [...spec.layers];
  for (let i = 0; i < ROUNDS; i++) {
    const want = layerDependencies(paths, files);
    if (!want.length) break;
    await Promise.all(want.map(load));
  }
  const layers = resolveLayers(paths, files, current, spec.overrides ?? {});
  const territory = geoTerritoryDisplay({ view: { options: display?.options ?? {}, toggles: display?.toggles ?? {} } });

  const projection = display?.mode === "map" ? "mercator" : "orthographic";
  const vp: Viewport = {
    width: ctx.width * LAYOUT,
    height: ctx.height * LAYOUT,
    // An orthographic globe's radius is its scale; a Mercator map is 2π × its scale wide.
    scale: projection === "orthographic" ? (Math.min(ctx.width, ctx.height) * LAYOUT * GLOBE_FILL) / 2 : (ctx.width * LAYOUT) / (2 * Math.PI),
    centerLng: camera.centerLng,
    centerLat: projection === "orthographic" ? camera.centerLat : 0,
    projection,
  };
  const proj = buildProjection(vp);
  const path = pathFor(proj);
  const land = await loadLand("110m");
  const features = landFeatures(land);
  const fills = territoryFills(features, land.neighbors, territory.fill, territory.palette);
  const marks = globeMarks(layers, vp, proj, { byIso: land.byIso, path });

  const c = palette(ctx.theme), s = surface(ctx.width, ctx.height), g = s.g;
  g.fillStyle = c.bg;
  g.fillRect(0, 0, s.width, s.height);
  g.scale(1 / LAYOUT, 1 / LAYOUT);
  const fill = (d: string | null | undefined, colour: string, opacity = 1) => {
    if (!d) return;
    g.globalAlpha = opacity;
    g.fillStyle = colour;
    g.fill(new Path2D(d));
    g.globalAlpha = 1;
  };
  const stroke = (d: string | null | undefined, colour: string, width: number, opacity = 1) => {
    if (!d) return;
    g.globalAlpha = opacity;
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.lineCap = "round";
    g.stroke(new Path2D(d));
    g.globalAlpha = 1;
  };
  // The ocean: the globe's sphere, or the whole map.
  if (projection === "orthographic") {
    const sphere = path({ type: "Sphere" });
    fill(sphere, c.faint);
    stroke(sphere, c.line, 0.75);
  } else fill(`M0 0H${vp.width}V${vp.height}H0Z`, c.faint);
  stroke(graticulePath(path), c.line, 0.5, 0.5);
  land.countries.forEach((f, i) => fill(path(f), fills?.[i] ?? c.line));
  if (territory.borders) stroke(borderPathOf(land, features, path, territory.outline), c.dim, 0.4);
  for (const m of marks.regions) {
    fill(m.path, m.color, m.opacity);
    stroke(m.path, c.bg, 0.4, 0.3);
  }
  for (const m of marks.polylines) {
    if (m.dash) g.setLineDash(m.dash.split(/\s+/).map(Number).filter(Number.isFinite));
    stroke(m.path, m.color, m.width, m.opacity);
    if (m.dash) g.setLineDash([]);
  }
  for (const m of marks.arcs) stroke(m.path, m.color, m.width, m.opacity);
  for (const m of marks.discs) {
    const d = `M${m.x + m.r} ${m.y}A${m.r} ${m.r} 0 1 0 ${m.x - m.r} ${m.y}A${m.r} ${m.r} 0 1 0 ${m.x + m.r} ${m.y}Z`;
    fill(d, m.color, m.opacity);
    stroke(d, c.bg, 0.75, 0.4);
  }
  for (const m of marks.markers) {
    g.beginPath();
    g.roundRect(m.x - 4, m.y - 4, 8, 8, m.symbol === "chokepoint" ? 4 : 1.5);
    g.fillStyle = m.color;
    g.fill();
    g.strokeStyle = "white";
    g.lineWidth = 1;
    g.stroke();
  }
  return s.canvas;
}
