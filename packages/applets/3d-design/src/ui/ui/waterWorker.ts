// The page's water worker: dist-apps/3d/water.js (scripts/workbench/bundle.mjs), asked by `./waterOffThread.ts`. It parses
// OSM's answers, reads CUDEM's blocks and cuts each tile's mask and depth (./waterJob.ts). Arrays go both ways as transfers.
import { WaterEngine, type WaterAsk } from "./waterJob";

const scope = self as unknown as { onmessage: ((e: MessageEvent<WaterAsk>) => void) | null; postMessage(m: unknown, transfer: Transferable[]): void };
const engine = new WaterEngine();

scope.onmessage = async ({ data }) => {
  const { answer, transfer } = await engine.handle(data);
  scope.postMessage(answer, transfer);
};
