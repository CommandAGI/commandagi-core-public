/**
 * A person placed in a 3D document (docs/formats.md § a person in the scene): what a Library drop of a definition that
 * is a person writes. A person is a robot of the document's declared scene (`<slot name="scene">`), placed by its
 * definition's address, with a humanoid routine of its own, as global/simulations/people-at-work declares its people.
 * The compile lowers it to its bodies (world/sim-bodies.js placeBodyRobots), and the 3D view draws it skinned.
 */
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { floatingDynamics } from "@commandagi/world/sim-bodies.js";

/** A person is a definition whose base floats and that declares a skinned model's look; never told by name or path. */
export function isPerson(definition: unknown): boolean {
  return !!floatingDynamics(definition)?.look;
}

/** How far ahead of where it stands a placed person's routine walks it, in metres. */
export const ROUTINE_WALK_M = 1.5;

const TAU = 2 * Math.PI;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 10000) / 10000;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Every id the document names: its scene's lists, its features, its bodies and its units (one namespace when compiled). */
function idsOf(doc: ThreeDDocument): Set<string> {
  const ids = new Set<string>([...Object.keys(doc.features ?? {}), ...Object.keys(doc.bodyMeta ?? {}), ...(doc.placements ?? []).map((u) => u.id)].map(slug));
  for (const v of Object.values(doc.scene ?? {}))
    if (Array.isArray(v)) for (const x of v) if (x && typeof x === "object" && "id" in x) ids.add(String((x as { id: unknown }).id));
  return ids;
}

/**
 * Place a person: `device` its definition's address (or ref), `at` where its feet stand (metres, the document's frame),
 * `yaw` the way it faces (radians, about z). It joins the scene's `robots` with an id no other thing of the document
 * has, and the scene's `policies` with a humanoid routine that visibly moves it: it looks about, walks 1.5 m ahead,
 * turns about and walks back, again and again. No look is written: a placement with none is given one by its id.
 * A document with no scene gets one. → the document and the person's id.
 */
export function placePerson(doc: ThreeDDocument, { device, at, yaw, name = "person" }: { device: string; at: [number, number, number]; yaw: number; name?: string }): { doc: ThreeDDocument; id: string } {
  const used = idsOf(doc), base = slug(name) || "person";
  let id = base;
  for (let n = 2; used.has(id) || used.has(`${id}-routine`); n++) id = `${base}-${n}`;
  const heading = r4(((yaw % TAU) + TAU) % TAU);
  const here: [number, number, number] = [r3(at[0]), r3(at[1]), r3(at[2])];
  const ahead = [r3(at[0] + ROUTINE_WALK_M * Math.cos(yaw)), r3(at[1] + ROUTINE_WALK_M * Math.sin(yaw))];
  const robot = { id, device, at: here, yaw: heading };
  const policy = {
    id: `${id}-routine`, kind: "humanoid", unit: id, repeat: true,
    routine: [
      { do: "idle", activity: "look", seconds: 4 },
      { do: "walk", route: [ahead] },
      { do: "turn", heading: r4((heading + Math.PI) % TAU) },
      { do: "walk", route: [[here[0], here[1]]] },
    ],
  };
  const scene = doc.scene ?? {};
  const list = (k: string) => (Array.isArray(scene[k]) ? (scene[k] as unknown[]) : []);
  return { doc: { ...doc, scene: { ...scene, robots: [...list("robots"), robot], policies: [...list("policies"), policy] } }, id };
}
