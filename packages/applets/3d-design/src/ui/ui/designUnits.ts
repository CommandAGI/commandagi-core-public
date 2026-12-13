/**
 * The units a design draws (docs/formats.md § a 3D document's units): its own `<unit>`s, and those of the 3D documents
 * it places, where the placement puts them (TalOS's warehouse places the aisle scene, whose G1 and H1 are its units).
 * Each is the device definition's model in its placed pose; a run's frame moves the design's own units (./unitLayer).
 *
 * `rotation` is in radians, as `PlacedUnit` says and as the design's physics (`scripts/hardware/physics-run.mjs`)
 * reads it, so a unit is drawn where its runs record it.
 */
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { deviceKey } from "@commandagi/world/factory.js";
import type { LoadedPart } from "../model/rebuild";

/** A column-major 4×4 (three.js's order), mm. */
export type Mat4 = number[];

export interface DrawnUnit {
  /** The unit's id in the design (`g1`), or under the placements that bring it (`aisle/g1`). */
  key: string;
  /** Its id in its own design: what a run of that design names it by (`robot.<id>.…`). */
  id: string;
  /** Its device definition: an address, or a ref relative to the open design's folder. */
  device: string;
  /**
   * The placed document that brings the unit, as the design's feature names it (none: the open design's own unit). A run
   * of that document poses it (`robot.<id>.…`); a run of another file does not.
   */
  scene?: string;
  /** Where its model frame stands in the design's frame. */
  matrix: Mat4;
}

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      o[c * 4 + r] = s;
    }
  return o;
}

/** x ↦ s q x + t, as a matrix (q a unit quaternion [x, y, z, w]). */
export function compose(t: readonly number[], q: readonly number[] = [0, 0, 0, 1], s = 1): Mat4 {
  const [x, y, z, w] = q as [number, number, number, number];
  return [
    (1 - 2 * (y * y + z * z)) * s, 2 * (x * y + z * w) * s, 2 * (x * z - y * w) * s, 0,
    2 * (x * y - z * w) * s, (1 - 2 * (x * x + z * z)) * s, 2 * (y * z + x * w) * s, 0,
    2 * (x * z + y * w) * s, 2 * (y * z - x * w) * s, (1 - 2 * (x * x + y * y)) * s, 0,
    t[0]!, t[1]!, t[2]!, 1,
  ];
}

/** A ref relative to a placed file, made relative to the open design's folder, or to the placed file's address. */
export function rebase(placedPath: string | undefined, ref: string): string {
  if (!placedPath || /^[a-z]+:\/\//.test(ref) || ref.startsWith("/")) return ref;
  const scheme = /^[a-z]+:\/\//.exec(placedPath)?.[0] ?? "";
  const parts = [...placedPath.slice(scheme.length).split("/").slice(0, -1), ...ref.split("/")], out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else out.push(p);
  }
  return scheme + out.join("/");
}

/**
 * The units of `doc` and of every 3D document it places (`parts`: the page's loaded placed files, whose placements the
 * page has already made relative to the open design's folder: `rebasedPlacements`), at most 4 deep. `base`: where the
 * document whose units these are lies, relative to the open design's folder (none: it is the open design).
 */
/**
 * A unit's turn as a quaternion: its front tilted up by `tilt_deg` about its own x, then its heading (radians) about
 * z: Rz(rotation)·Rx(−tilt), the rule its model is drawn by (world/geometry.js transform) and its scene robot is placed
 * by (world/sim-robots.js placement).
 */
export function unitTurn(rotation = 0, tiltDeg = 0): [number, number, number, number] {
  const sz = Math.sin(rotation / 2), cz = Math.cos(rotation / 2), t = (tiltDeg * Math.PI) / 180, sx = Math.sin(-t / 2), cx = Math.cos(t / 2);
  return [cz * sx, sz * sx, sz * cx, cz * cx];
}

/**
 * A placement that brings its file's scene (`<externalPart … scene />`, world/placed-scenes.js) brings its units into
 * the open design's scene: each is then the open design's own unit, by its scene id (`place-ana`, the robot its scene
 * places), so the live world and a run of the open design pose it and its model is not drawn beside its person.
 * `own`: the id prefix of a document whose units are the open design's (`""` for the open design itself), or null.
 */
export function designUnits(doc: ThreeDDocument, parts: ReadonlyMap<string, LoadedPart>, at: Mat4 = IDENTITY, prefix = "", base?: string, depth = 0, own: string | null = ""): DrawnUnit[] {
  const out: DrawnUnit[] = [];
  for (const u of doc.placements ?? []) {
    const local = compose(u.position ?? [0, 0, 0], unitTurn(u.rotation ?? 0, u.tilt_deg ?? 0));
    out.push({ key: `${prefix}${u.id}`, id: own !== null ? `${own}${u.id}` : u.id, device: deviceKey(rebase(base, u.device), u.inputs), ...(own !== null ? {} : { scene: base }), matrix: mul(at, local) });
  }
  if (depth >= 4) return out;
  for (const f of Object.values(doc.features ?? {})) {
    if (f.type !== "externalPart") continue;
    // A placed document the 3D service built alone is held as its triangles, with the document beside them.
    const loaded = parts.get(linkedModelCacheKey(f));
    const placedDoc = loaded?.kind === "document" ? loaded.doc : loaded?.kind === "mesh" ? loaded.document : undefined;
    if (!placedDoc) continue;
    const p = f.placement, s = (p.scale ?? 1) * (p.scaleXYZ?.[0] ?? 1);
    const where = f.path ?? f.fileName;
    out.push(...designUnits(placedDoc, parts, mul(at, compose(p.position, p.quaternion, s)), `${prefix}${f.id}/`, where, depth + 1, own !== null && f.scene ? `${own}${f.id}-` : null));
  }
  return out;
}

/** The world whose model the open design is (the host's `designRuns.world`): its ref and its units as it places them. */
export interface WorldOfModel {
  ref: string;
  units: readonly { id: string; device: string; position: number[]; rotation: number; tilt_deg?: number }[];
}

/**
 * The design's units with the units of the world whose model it is: each where the world places it, named by the
 * world's ref as its `scene`, so a run of the world poses it (./unitLayer) and a run of the design does not. A unit is
 * the world's: the design's own unit of the same id is not drawn beside it.
 */
export function withWorldUnits(units: DrawnUnit[], world: WorldOfModel | null): DrawnUnit[] {
  if (!world?.units.length) return units;
  const ids = new Set(world.units.map((u) => u.id));
  const placed = world.units.map((u) => ({ key: `world/${u.id}`, id: u.id, device: u.device, scene: world.ref, matrix: compose(u.position, unitTurn(u.rotation, u.tilt_deg ?? 0)) }));
  return [...units.filter((u) => u.scene !== undefined || !ids.has(u.id)), ...placed];
}
