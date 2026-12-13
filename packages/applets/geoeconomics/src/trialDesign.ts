/**
 * **A trial, saved as a design** — the studio's bridge to the rest of the workbench.
 *
 * The studio compiles each trial into one scene of the one simulation format (`./simulation` `geoSimScene`) and steps
 * it in memory. The workbench's globe, graph explorer, charts, run replay and the host's tools read a trial only when
 * it is a FILE: a design (`<name>/<name>.3d.tsx`, docs/formats.md § a 3D document's units) whose scene slot is the
 * trial's. A simulation is a design, never a world: a world names real things. This module builds that design and its
 * text — nothing here writes, so the studio's host decides where the file lands.
 *
 * **A place is placed only where the bundled world knows it** (`entityLocation`): a country, a port, a chokepoint, a
 * fab, a mine. A bloc, a household or a project's own building is left without `at`, because a coordinate this applet
 * does not have is one it would have to invent — the same rule `./rungs` states for staging, and `./world` for the map
 * (docs/wave-g.md § 11.2). A place the tables know is also NAMED as a person says it ("United States", not "nation:US")
 * and typed as what it is: a strait stages at the `region` rung but is a `chokepoint`, and a world names real things.
 *
 * The design is the trial as it is NOW: saving again replaces the file. The studio is the trial's source, so edits
 * belong there, not in the design's code.
 *
 * Pure: no React, no store, no I/O, no clock.
 */
import { emptyThreeD, writeBackThreeD } from "@commandagi/app-3d-design/code-source";
import { stagePlan } from "@commandagi/document/stage";
import type { SimScene } from "@commandagi/world/sim.js";
import { geoSimScene, trialStep, type GeoTrialSimulationInput } from "./simulation";
import { geoStageGraph } from "./stageGraph";
import { entityLocation } from "./world";
import { geoEntityIdOf } from "./rungs";

/** The design these functions declare: its name, its description slot and its scene slot. */
export interface TrialDesign {
  name: string;
  description: string;
  scene: Record<string, unknown>;
}

export interface TrialDesignOptions {
  /** The trial's name, as the studio words it: the design is named for the trial a person saved. */
  name: string;
  /** Overrides the generated description. */
  description?: string;
}

/** The scene a trial compiles to: what the saved design holds, and what a run of it steps. */
export function trialScene(input: GeoTrialSimulationInput): SimScene {
  return geoSimScene(stagePlan(geoStageGraph(input.graph), {}), trialStep(input)).scene;
}

/**
 * The entity type a place is, where the format can say it more precisely than the rung does. A port, a chokepoint, a
 * fab or a mine stages at a national-scale rung (`region`, `firm`) but is not a region or a firm: a world names real
 * things, so the Strait of Hormuz is a `chokepoint`, not a `region`.
 */
const PLACE_TYPE: Record<string, string | undefined> = {
  country: undefined, // a country keeps its rung's type: a `state` or a `bloc`
  port: "port",
  chokepoint: "chokepoint",
  facility: "facility",
  mine: "facility",
};

/** The trial as a design: its compiled scene, each entity placed and named where the bundled world knows it. */
export function trialDesign(
  input: GeoTrialSimulationInput,
  { name, description }: TrialDesignOptions,
): TrialDesign {
  const scene = trialScene(input);
  // The scene's own `name` is the compiler's placeholder; a design's scene takes the design's name (`sceneOf`).
  const { name: _compiled, ...rest } = scene as SimScene & Record<string, unknown>;
  const entities = ((rest.entities ?? []) as Record<string, unknown>[]).map((e) => {
    const place = typeof e.label === "string" ? entityLocation(geoEntityIdOf(e.label)) : null;
    if (!place) return e;
    const type = PLACE_TYPE[place.kind];
    // `at` is [latitude, longitude] in the scene's own words (`world/sim.js`), the order `entityLocation` does not use.
    // The id stays the systems' member id; the label is the place a person reads.
    return { ...e, label: place.name, at: [place.lat, place.lng], ...(type ? { type } : {}) };
  });
  return {
    name,
    description: description ?? trialDesignDescription(name, rest, entities),
    scene: { ...rest, entities },
  };
}

/**
 * What the design is, in the file, for a reader who did not come from the studio: the trial it is, what it computes,
 * and the claim its numbers make — which is the claim the format makes for every system (`SEMANTICS`), stated where
 * the file is read rather than only where the studio draws it.
 */
function trialDesignDescription(
  name: string,
  scene: Record<string, unknown>,
  entities: readonly Record<string, unknown>[],
): string {
  const systems = (scene.systems ?? []) as { kind?: string }[];
  const kinds = [...new Set(systems.map((s) => String(s.kind ?? "")))].filter(Boolean);
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    `${name}: a geoeconomics studio trial saved as one design.`,
    `${count(entities.length, "entity", "entities")}, ` +
      `${count(((scene.relations ?? []) as unknown[]).length, "relation", "relations")}, ` +
      `${count(systems.length, "system", "systems")}${kinds.length ? ` (${kinds.join(", ")})` : ""}.`,
    "Structural calculations only — an accounting identity, a requirements calculation, an equilibrium of declared",
    "payoffs — never a calibrated forecast. The trial in the studio's project is the source of this file: save it",
    "again from the studio rather than editing it here.",
  ].join(" ");
}

/** A folder name for a design: lowercase letters, digits and dashes, from the trial's name. */
export function trialDesignSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    // A letter's accent is a combining mark after NFKD, and a folder name keeps the letter and drops the mark.
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "trial";
}

/**
 * The design's path, relative to the project folder: `<slug>/<slug>.3d.tsx`. Two trials may share a name, so the
 * folder is unique among the roster's names — the first keeps the plain slug, the rest take `-2`, `-3`.
 */
export function trialDesignPath(names: readonly string[], index: number): string {
  // Walk the roster up to this trial so every earlier trial keeps the folder it was given: the folder a person saw
  // does not move when a later trial is renamed.
  const used = new Set<string>();
  let folder = trialDesignSlug(names[index] ?? "");
  for (let i = 0; i <= index; i += 1) {
    const base = trialDesignSlug(names[i] ?? "");
    folder = base;
    for (let n = 2; used.has(folder); n += 1) folder = `${base}-${n}`;
    used.add(folder);
  }
  return `${folder}/${folder}.3d.tsx`;
}

/**
 * The design's text, written by the 3D app's own writer as it writes the first edit of an empty file (its description
 * and scene slots), never a second serializer.
 */
export function trialDesignText(design: TrialDesign, path: string): string {
  const before = emptyThreeD(design.name);
  const written = writeBackThreeD("", { id: design.name, nodes: {}, meta: {} }, before, { ...before, description: design.description, scene: design.scene }, design.name);
  if (written.kind !== "ok") throw new Error(`${path} was not written: ${written.reason}`);
  return written.text;
}

/**
 * The members a saved design draws nowhere: the bundled tables do not place them, and they are not a boundary account
 * (which the model puts outside the map on purpose). A save reports the count, so a person learns that part of the
 * trial is off the globe rather than finding it missing later (`ui/lib/store.ts` `saveTrialAsSimulation`).
 *
 * A member is one entry, not one per stage: each system's stage lists the same places, and a person counts places.
 */
export function trialDesignUnplaced(design: TrialDesign): string[] {
  const labels = ((design.scene.entities ?? []) as Record<string, unknown>[])
    .filter((e) => e.boundary !== true && !Array.isArray(e.at))
    .map((e) => String(e.label ?? e.id ?? ""));
  return [...new Set(labels)];
}
