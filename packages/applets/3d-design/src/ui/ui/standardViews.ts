/**
 * The viewport's cameras for the standard views and the nav cube's faces. Both follow the one table of views
 * (`@commandagi/3d-core/drawing-render` VIEW_FRAMES, which the drawings read too): a camera stands along its view's `toViewer`,
 * a cube face's `dir` is it (standardViews.test.ts).
 *
 * The world is Z up. The front view stands on the -Y side and looks toward +Y, with +X to the right; the right view
 * stands on the +X side; the top view above. The iso view stands at front, right and above, so it shows those three
 * faces. A cube face is the side of the model the viewer stands on in its view: the camera of a view sits along its
 * face's `dir`. Pure: no DOM, no renderer.
 */
import type { ThreeDViewName } from "./viewportApi";

export type Vec3 = [number, number, number];

/** A view's camera about its target: `theta` from +X toward +Y, `phi` from +Z (radians). */
export const VIEW_PRESETS: Record<ThreeDViewName, { theta: number; phi: number }> = {
  iso: { theta: -Math.PI * 0.25, phi: Math.acos(1 / Math.sqrt(3)) },
  top: { theta: -Math.PI * 0.5, phi: 0.01 },
  bottom: { theta: -Math.PI * 0.5, phi: Math.PI - 0.01 },
  front: { theta: -Math.PI * 0.5, phi: Math.PI * 0.5 },
  back: { theta: Math.PI * 0.5, phi: Math.PI * 0.5 },
  left: { theta: Math.PI, phi: Math.PI * 0.5 },
  right: { theta: 0, phi: Math.PI * 0.5 },
};

/** Where the camera stands from its target, at a distance and two angles. */
export function orbitOffset(radius: number, theta: number, phi: number): Vec3 {
  return [radius * Math.sin(phi) * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi)];
}

/**
 * The cube's faces. `transform` places a face's quad in world-axis local space (x = +X, y = +Y, z = +Z), and `dir` is
 * its outward normal, so it must point the way `transform` moves the quad. `shade` is a fixed tone per face (top
 * lightest, bottom darkest), so the cube reads as a lit solid.
 */
export const CUBE_FACES: readonly { view: Exclude<ThreeDViewName, "iso">; transform: string; dir: Vec3; shade: "top" | "side" | "bottom" }[] = [
  { view: "top", transform: "translateZ(28px)", dir: [0, 0, 1], shade: "top" },
  { view: "bottom", transform: "rotateX(180deg) translateZ(28px)", dir: [0, 0, -1], shade: "bottom" },
  { view: "front", transform: "rotateX(90deg) translateZ(28px)", dir: [0, -1, 0], shade: "side" },
  { view: "back", transform: "rotateX(-90deg) translateZ(28px)", dir: [0, 1, 0], shade: "side" },
  { view: "right", transform: "rotateY(90deg) translateZ(28px)", dir: [1, 0, 0], shade: "side" },
  { view: "left", transform: "rotateY(-90deg) translateZ(28px)", dir: [-1, 0, 0], shade: "side" },
];

/** The views of the Views menu, in its order. */
export const VIEW_ITEMS: readonly ThreeDViewName[] = ["iso", "top", "bottom", "front", "back", "left", "right"];

/** A label is shown while its face turns at least this much toward the viewer (cosine). */
export const LABEL_SHOWN = 0.15;

/**
 * The cube's rotation in CSS terms, flat column-major 3×3, from the camera's world→view matrix (column-major 4×4
 * elements): the view rotation with the Y row negated, because CSS Y points down.
 */
export function navCubeColumns(worldToView: ArrayLike<number>): number[] {
  const e = worldToView;
  return [e[0]!, -e[1]!, e[2]!, e[4]!, -e[5]!, e[6]!, e[8]!, -e[9]!, e[10]!];
}

/** Where a face's label sits on screen (px from the cube's centre) and how much the face turns to the viewer. */
export function labelPlace(dir: Vec3, columns: readonly number[], radius: number): { x: number; y: number; toViewer: number } {
  const [c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0, c6 = 0, c7 = 0, c8 = 0] = columns;
  const [vx, vy, vz] = dir;
  return { x: (c0 * vx + c3 * vy + c6 * vz) * radius, y: (c1 * vx + c4 * vy + c7 * vz) * radius, toViewer: c2 * vx + c5 * vy + c8 * vz };
}

/**
 * The orbit a design's `view` camera stands for (`<slot name="view" value={{ camera: { yaw, pitch, distance, target } }} />`,
 * the convention of the simulation editor's scene view: the eye at target + distance·(cos pitch·cos yaw, cos pitch·sin
 * yaw, sin pitch), radians and mm), so a design opens on the same camera in both. Null when the view gives no camera
 * with a distance and a target (a `fit` camera, or none): the viewport then fits what it draws.
 */
export function viewOrbit(view: { camera?: { yaw?: number; pitch?: number; distance?: number; target?: readonly number[]; fit?: boolean } } | null | undefined): { target: Vec3; radius: number; theta: number; phi: number } | null {
  const c = view?.camera;
  if (!c || !Number.isFinite(c.yaw) || !Number.isFinite(c.pitch) || !(Number(c.distance) > 0) || !Array.isArray(c.target) || c.target.length !== 3 || !c.target.every(Number.isFinite)) return null;
  return { target: [c.target[0]!, c.target[1]!, c.target[2]!], radius: c.distance!, theta: c.yaw!, phi: Math.PI / 2 - c.pitch! };
}
