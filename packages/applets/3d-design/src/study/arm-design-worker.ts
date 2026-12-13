// The study mode's arm-design sweep in a worker (./arm-design-sweep.ts). scripts/workbench/bundle.mjs builds this file
// into dist-apps/sim/arm-design.js beside the engine's Rapier (dist-apps/sim/rapier.js), which it imports by URL.
import RAPIER from "@dimforge/rapier3d-compat";
import { serveArmDesignSweep, type FromWorker, type SweepPort, type ToWorker } from "./arm-design-sweep";

let ready: Promise<unknown> | null = null;
serveArmDesignSweep(self as unknown as SweepPort<ToWorker, FromWorker>, () => (ready ??= (RAPIER as unknown as { init(): Promise<void> }).init().then(() => RAPIER)));
