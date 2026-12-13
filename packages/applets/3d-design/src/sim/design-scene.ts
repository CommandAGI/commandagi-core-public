// THE 3D DOCUMENT AS A SCENE MODULE of the simulation session (runtime/adapters/sim-host.js; docs/formats.md § the
// simulation session): what the session's host loads to run a 3D document. It compiles the document there, off the
// page's thread (the compile makes a hull of every solid: the exocortex helmet's 417 bodies took 23 to 31 s of the page's
// thread for each world built, 2026-11-06), reads each frame in the viewport's terms with its arrays transferred, carries
// the cloths from one world to the next, and keeps worlds at rest in the kept builds' database (sim/kept-db.ts).
// scripts/workbench/bundle.mjs builds this file into dist-apps/sim/design-scene.js beside the engine's Rapier.
import type { SimEngine } from "@commandagi/adapters/sim-engine.js";
import { EngineWorld, type CarriedCloth, type EngineFrame, type SettledState } from "./engine-world";
import { documentToSimScene, type CompiledScene, type SimSceneInput } from "./compile";
import { indexedDbSettledStore } from "./kept-db";

/** This bundle's build: bundle.mjs writes the hash of this file and its Rapier here, so a world kept by one engine is not started by another. */
export const build = "design-scene-build-unset";

/** What a load asks of the viewport's world when it answers a command (`read`). */
export interface DesignRead { particle: { sceneId: string; index: number }; rod: string }
export interface DesignReadAnswer { at: [number, number, number] | null; rodRest: number[][][] | null }

export const compile = (source: SimSceneInput): CompiledScene => documentToSimScene(source.doc, source.geoms, source.options);

export const keptStore = () => (typeof indexedDB === "undefined" ? null : indexedDbSettledStore<SettledState>());

/** The arrays a frame carries, handed over to the page rather than copied. */
export function frameTransfer(f: EngineFrame): Transferable[] {
  const out: ArrayBuffer[] = [];
  for (const a of Object.values(f.points)) out.push(a.buffer as ArrayBuffer);
  for (const a of Object.values(f.pressure)) out.push(a.buffer as ArrayBuffer);
  for (const a of Object.values(f.sets)) out.push(a.buffer as ArrayBuffer);
  for (const a of Object.values(f.plant ?? {})) out.push(a.buffer as ArrayBuffer);
  for (const r of Object.values(f.rods)) for (const a of [...r.strands, ...r.yieldRatio]) out.push(a.buffer as ArrayBuffer);
  return [...new Set(out)];
}

export function attach(engine: SimEngine, compiled: CompiledScene) {
  const world = new EngineWorld(compiled, engine);
  // The page poses from the engine's frame its people (ui/personLayer.ts), the robots the world drives (the unit layer)
  // and the scene's declared bodies (ui/sceneShapes.ts): a scene with any of them has the frame come along. Without it
  // the relay's arms and the cube scene's cube stood still in the view while their world played (2026-11-26).
  const scene = compiled.scene as { robots?: unknown[]; bodies?: unknown[] };
  const withFrame = (compiled.people?.length ?? 0) > 0 || (scene.robots?.length ?? 0) > 0 || (scene.bodies?.length ?? 0) > 0;
  return {
    view() {
      const view = world.frame();
      return { view, transfer: frameTransfer(view), withFrame };
    },
    carry: () => world.cloths(),
    resume: (carried: ReadonlyMap<string, CarriedCloth>) => world.resume(carried),
    /** Each rod's rest shape as the world was built (mm). */
    info() {
      const rodRest: Record<string, number[][][]> = {};
      for (const r of compiled.rods) {
        const rest = world.rodRest(r.featureId);
        if (rest) rodRest[r.featureId] = rest;
      }
      return { rodRest };
    },
    /** Where a particle is and a rod's rest shape, the moment a command took effect (a bend past yield changed the shape). */
    read: ({ particle, rod }: DesignRead): DesignReadAnswer => ({ at: world.particleAt(particle.sceneId, particle.index), rodRest: world.rodRest(rod) }),
  };
}
